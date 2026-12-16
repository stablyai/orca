/** Antigravity terminal workers' permission prompts: read from the caught-up screen, answered by
 *  sending the single-use allow or refuse option's digit key, and closed once the prompt leaves. */
import { createHash } from 'node:crypto'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import {
  antigravityScreenShowsDeclined,
  parseAntigravityPermissionPrompt,
  type AntigravityPermissionPrompt
} from '../../../terminal/wait/antigravity-permission-prompt'
import { reportWorkerApprovalClosed } from '../turn-stops/worker-turn-stop-report'
import type {
  WorkerApprovalDecision,
  WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import type { RuntimeTerminalRowMetadata } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { firstWithin } from './first-within'
import type {
  TerminalWorkerApprovalAnswer,
  TerminalWorkerApprovalCloseHow,
  TerminalWorkerApprovalHoldsDeps
} from './terminal-worker-approval-hold'
import { TERMINAL_APPROVAL_ID_PREFIX } from './worker-approval-report'
import { antigravityApprovalPayload as holdPayload } from './worker-approval'

const DIALOG_POLL_MS = 500
const WORKER_ENDED: TerminalWorkerApprovalCloseHow = { by: 'worker-ended', decision: null }

export type AntigravityRuledScreen = {
  lines: readonly string[]
  tailRows?: readonly RuntimeTerminalRowMetadata[]
}

export type AntigravityTerminalApprovalHoldsDeps = Pick<
  TerminalWorkerApprovalHoldsDeps,
  'notify' | 'resolveWorker' | 'processIncarnation' | 'readScreen' | 'setTimer'
> & {
  /** Unredacted caught-up screen with wrap metadata so the parser owns one unified redaction pass. */
  readRuledScreen?: (paneKey: string) => AntigravityRuledScreen | null
  readAgentType: (paneKey: string) => string | undefined
  isPaneWorking: (paneKey: string) => boolean
  /** `stillOpen` is asked at the write itself: a send can queue behind plugin hooks and other writes. */
  sendKey: (handle: string, key: string, stillOpen: () => boolean) => Promise<boolean>
}

type Hold = {
  approvalId: string
  paneKey: string
  handle: string
  incarnation: string | null
  db: OrchestrationDb
  dispatch: DispatchContextRow
  prompt: AntigravityPermissionPrompt
  state: 'open' | 'answering' | 'answered' | 'closed'
  reported: boolean
  timer: { cancel: () => void } | null
}

function refused(message: string): TerminalWorkerApprovalAnswer {
  return { ok: false, code: 'approval_refused', message }
}

function matchesHoldPrompt(hold: Hold, screen: AntigravityRuledScreen | null) {
  const current = screen && parseAntigravityPermissionPrompt(screen.lines, screen.tailRows)
  return current?.fingerprint === hold.prompt.fingerprint ? current : null
}

function mintApprovalId(seed: unknown[]): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(['antigravity', ...seed]))
    .digest('hex')
  return `${TERMINAL_APPROVAL_ID_PREFIX}${hash.slice(0, 16)}`
}

export class AntigravityTerminalApprovalHolds {
  private readonly byApprovalId = new Map<string, Hold>()
  private readonly openByPane = new Map<string, Hold>()
  private sequence = 0

  constructor(private readonly deps: AntigravityTerminalApprovalHoldsDeps) {}

  markReported(approvalId: string): void {
    const hold = this.byApprovalId.get(approvalId)
    if (hold) {
      hold.reported = true
    }
  }

  isHeld(approvalId: string): boolean {
    return this.byApprovalId.has(approvalId)
  }

  hasOpenApproval(paneKey?: string): boolean {
    const hold = paneKey === undefined ? undefined : this.openByPane.get(paneKey)
    return paneKey === undefined
      ? this.openByPane.size > 0
      : hold !== undefined && this.stillBound(hold)
  }

  /** Closes an open hold promptly once the pane leaves the prompt for working or rest. */
  observePaneChange(change: AgentPaneChange): void {
    const hold = this.openByPane.get(change.paneKey)
    if (hold?.state === 'open') {
      this.closeIfPromptLeft(hold)
    }
  }

  async takeOpenApproval(
    paneKey: string,
    dispatchId: string
  ): Promise<WorkerApprovalPayload | null> {
    if (this.deps.readAgentType(paneKey) !== 'antigravity') {
      return null
    }
    const prompt = await firstWithin(this.deps.setTimer, () => {
      const screen = this.readScreen(paneKey)
      return screen ? parseAntigravityPermissionPrompt(screen.lines, screen.tailRows) : null
    })
    const worker = prompt ? this.deps.resolveWorker(paneKey) : null
    if (!prompt || worker?.dispatch.id !== dispatchId) {
      return null
    }
    const existing = this.openByPane.get(paneKey)
    if (existing) {
      if (
        existing.state === 'open' &&
        existing.dispatch.id === dispatchId &&
        existing.prompt.fingerprint === prompt.fingerprint &&
        this.stillBound(existing)
      ) {
        return holdPayload(existing)
      }
      this.close(existing, null)
    }
    this.sequence += 1
    const incarnation = this.deps.processIncarnation(worker.handle)
    const hold: Hold = {
      approvalId: mintApprovalId([
        paneKey,
        dispatchId,
        incarnation,
        prompt.fingerprint,
        this.sequence
      ]),
      paneKey,
      handle: worker.handle,
      incarnation,
      db: worker.db,
      dispatch: worker.dispatch,
      prompt,
      state: 'open',
      reported: false,
      timer: null
    }
    this.byApprovalId.set(hold.approvalId, hold)
    this.openByPane.set(paneKey, hold)
    this.watchDialog(hold)
    return holdPayload(hold)
  }

  async answer(input: {
    dispatchId: string
    approvalId: string
    decision: WorkerApprovalDecision
    message: string
  }): Promise<TerminalWorkerApprovalAnswer> {
    const { dispatchId, approvalId, decision } = input
    const notOpen: TerminalWorkerApprovalAnswer = {
      ok: false,
      code: 'approval_not_open',
      message: `This prompt is no longer open: ${approvalId} was answered, or left the worker's screen.`
    }
    const hold = this.byApprovalId.get(approvalId)
    if (!hold || hold.state !== 'open' || hold.dispatch.id !== dispatchId) {
      return notOpen
    }
    if (!this.stillBound(hold)) {
      this.close(hold, WORKER_ENDED)
      return notOpen
    }
    const option = hold.prompt[decision]
    if (!option) {
      return {
        ok: false,
        code: 'approval_option_missing',
        message: `Approval ${approvalId} offers no way to ${decision === 'deny' ? 'refuse' : 'allow'} just this request. A person must answer it in the worker's terminal.`
      }
    }
    const before = await firstWithin(this.deps.setTimer, () => this.readScreen(hold.paneKey))
    if (hold.state !== 'open' || !this.stillBound(hold)) {
      return notOpen
    }
    if (!before) {
      return refused(
        `Orca could not read the worker's screen to check ${approvalId}, so it sent no answer. Try again.`
      )
    }
    const liveOption = matchesHoldPrompt(hold, before)?.[decision]
    if (!liveOption || liveOption.key !== option.key) {
      this.closeFromScreen(hold, before.lines)
      return notOpen
    }
    hold.state = 'answering'
    hold.timer?.cancel()
    hold.timer = null
    const shown = (): boolean =>
      this.stillBound(hold) &&
      matchesHoldPrompt(hold, this.readScreen(hold.paneKey))?.[decision]?.key === option.key
    const written = await this.deps.sendKey(hold.handle, option.key, shown).catch(() => false)
    const left = written
      ? await firstWithin(this.deps.setTimer, () => {
          const screen = this.readScreen(hold.paneKey)
          return screen && !matchesHoldPrompt(hold, screen) ? true : null
        })
      : null
    if (!left || hold.state !== 'answering') {
      return this.reopenOrClose(
        hold,
        notOpen,
        written
          ? `The worker's terminal did not take the answer to ${approvalId}, so the prompt is still open. Try again.`
          : `Orca could not send the answer to ${approvalId} in the worker's terminal. Try again.`
      )
    }
    hold.state = 'answered'
    this.release(hold)
    return {
      ok: true,
      approval: holdPayload(hold),
      optionLabel: liveOption.label,
      reasonDelivered: false
    }
  }

  private reopenOrClose(
    hold: Hold,
    notOpen: TerminalWorkerApprovalAnswer,
    message: string
  ): TerminalWorkerApprovalAnswer {
    if (hold.state !== 'answering') {
      return notOpen
    }
    hold.state = 'open'
    if (this.closeIfPromptLeft(hold)) {
      return notOpen
    }
    this.watchDialog(hold)
    return refused(message)
  }

  private watchDialog(hold: Hold): void {
    hold.timer = this.deps.setTimer(() => {
      if (hold.state === 'open' && !this.closeIfPromptLeft(hold)) {
        this.watchDialog(hold)
      }
    }, DIALOG_POLL_MS)
  }

  private readScreen(paneKey: string): AntigravityRuledScreen | null {
    if (this.deps.readRuledScreen) {
      return this.deps.readRuledScreen(paneKey)
    }
    const lines = this.deps.readScreen(paneKey)
    return lines ? { lines } : null
  }

  private closeIfPromptLeft(hold: Hold): boolean {
    if (!this.stillBound(hold)) {
      this.close(hold, WORKER_ENDED)
      return true
    }
    const screen = this.readScreen(hold.paneKey)
    if (screen && !matchesHoldPrompt(hold, screen)) {
      this.closeFromScreen(hold, screen.lines)
      return true
    }
    return false
  }

  private closeFromScreen(hold: Hold, lines: readonly string[]): void {
    const how: TerminalWorkerApprovalCloseHow | null = !this.stillBound(hold)
      ? WORKER_ENDED
      : this.deps.isPaneWorking(hold.paneKey)
        ? { by: 'worker-terminal', decision: 'allow' }
        : antigravityScreenShowsDeclined(lines)
          ? { by: 'worker-terminal', decision: 'deny' }
          : null
    this.close(hold, how)
  }

  private close(hold: Hold, how: TerminalWorkerApprovalCloseHow | null): void {
    if (hold.state === 'answered' || hold.state === 'closed') {
      return
    }
    hold.state = 'closed'
    this.release(hold)
    if (!hold.reported) {
      return
    }
    hold.reported = false
    const approval = holdPayload(hold, {
      by: how?.by ?? 'unknown',
      decision: how?.decision ?? null,
      reason: null,
      reasonDelivered: false
    })
    reportWorkerApprovalClosed(hold.db, hold.dispatch, { from: hold.handle, approval }, this.deps)
  }

  private release(hold: Hold): void {
    hold.timer?.cancel()
    hold.timer = null
    if (this.openByPane.get(hold.paneKey) === hold) {
      this.openByPane.delete(hold.paneKey)
    }
    this.byApprovalId.delete(hold.approvalId)
  }

  private stillBound(hold: Hold): boolean {
    const worker = this.deps.resolveWorker(hold.paneKey)
    return (
      worker?.dispatch.id === hold.dispatch.id &&
      worker.handle === hold.handle &&
      this.deps.processIncarnation(hold.handle) === hold.incarnation
    )
  }
}
