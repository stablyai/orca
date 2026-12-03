import { OrcaRuntimeWithSubmitTerminalAgentPrompt } from './terminal-agent-prompt-submit'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitCondition
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalPromptSubmit } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isCompleteAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import {
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'
import { hasCachedUnexpectedLaunchComposerText } from '../wait/launch-unexpected-composer-text'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import { isShellInFront } from './terminal-command-paint-record'
import { DoubaoComposerContexts, doubaoSubmitDraft } from './doubao-composer-context'
const CLAUDE_AGENT_PROMPT_RENDER_TIMEOUT_MS = 8000

const CLAUDE_AGENT_PROMPT_RENDER_QUIET_MS = 1500

/** How long a composer must keep showing the whole paste before Enter, outlasting paste-burst windows. */
const AGENT_PROMPT_RENDER_DRAFT_SETTLE_MS = 300

// Claude shows its cursor before composer rendering settles.
const CLAUDE_AGENT_PROMPT_RENDER_MARKER = '\x1b[?25h'

type AgentPromptRenderWaitEnd = NonNullable<RuntimeTerminalPromptSubmit['renderWait']>

export abstract class OrcaRuntimeWithCreateAgentPromptRenderGate extends OrcaRuntimeWithSubmitTerminalAgentPrompt {
  private readonly doubaoContexts = new DoubaoComposerContexts()

  prepareDoubaoComposerSubmit(
    ptyId: string,
    data: string,
    inputKind: TerminalInputKind
  ): { data: string; rejected: () => void } | null {
    if (
      process.platform !== 'win32' ||
      data !== '\r' ||
      (inputKind !== 'driving' && inputKind !== 'launch')
    ) {
      return null
    }
    const pty = this.ptysById.get(ptyId)
    const launch = pty?.launchEvidence
    if (
      !pty?.connected ||
      pty.connectionId ||
      pty.isWsl ||
      launch?.kind !== 'held' ||
      launch.agent !== 'doubao' ||
      (launch.incarnationId && launch.incarnationId !== pty.incarnationId) ||
      isShellInFront(pty)
    ) {
      return null
    }
    const state = this.readWholeScreenModel(ptyId)
    if (!state || state.outputSequence !== this.getPtyOutputSequence(ptyId)) {
      return null
    }
    const draft = doubaoSubmitDraft(state.emulator.getCursorLineContext())
    if (!draft) {
      return null
    }
    if (draft.startsWith('/')) {
      if (/^\/(?:new|clear|resume|sessions)(?:\s|$)/i.test(draft)) {
        this.doubaoContexts.reset(pty)
      }
      return null
    }
    const handle = this.getOrchestrationMailboxTerminal(ptyId)?.handle
    return handle ? this.doubaoContexts.prepare(pty, launch.token, handle) : null
  }

  /** A wait on an Agent-slept pane, answered as for an idle agent; null when the handle isn't slept. */
  protected abstract waitForSleptAgent(
    handle: string,
    options?: {
      condition?: RuntimeTerminalWaitCondition
      timeoutMs?: number
      signal?: AbortSignal
    }
  ): Promise<RuntimeTerminalWait> | null

  protected createAgentPromptRenderGate(
    ptyId: string,
    pasteIngestMs: number,
    prompt?: string
  ): {
    arm: () => void
    wait: () => Promise<AgentPromptRenderWaitEnd>
    dispose: () => void
  } | null {
    const pty = this.ptysById.get(ptyId)
    if (!['claude', 'codex'].includes(pty?.launchAgent ?? pty?.foregroundAgent ?? '')) {
      return null
    }
    let armed = false
    let observedMarker = false
    let settled: AgentPromptRenderWaitEnd | null = null
    let ingested = pasteIngestMs <= 0
    // Arm and marker both set this cap; use an absolute deadline to avoid charging ingest twice.
    const ingestDeadlineAt = Date.now() + pasteIngestMs
    let markerCarry = ''
    let quietTimer: NodeJS.Timeout | null = null
    let hardTimer: NodeJS.Timeout | null = null
    let ingestTimer: NodeJS.Timeout | null = null
    let resolveRender!: (end: AgentPromptRenderWaitEnd) => void
    const rendered = new Promise<AgentPromptRenderWaitEnd>((resolve) => {
      resolveRender = resolve
    })

    const clearGateTimers = (): void => {
      if (quietTimer) {
        clearTimeout(quietTimer)
        quietTimer = null
      }
      if (hardTimer) {
        clearTimeout(hardTimer)
        hardTimer = null
      }
      if (ingestTimer) {
        clearTimeout(ingestTimer)
        ingestTimer = null
      }
      if (draftSettleTimer) {
        clearTimeout(draftSettleTimer)
        draftSettleTimer = null
      }
    }
    const finish = (end: AgentPromptRenderWaitEnd): void => {
      if (settled) {
        return
      }
      settled = end
      composerProof = false
      clearGateTimers()
      resolveRender(end)
    }
    const armQuietTimer = (): void => {
      // Quiet starts after complete ingestion; silence during paste cannot settle it.
      if (!ingested) {
        return
      }
      if (quietTimer) {
        clearTimeout(quietTimer)
      }
      quietTimer = setTimeout(() => finish('quiet'), CLAUDE_AGENT_PROMPT_RENDER_QUIET_MS)
    }
    const armHardTimer = (): void => {
      if (hardTimer) {
        clearTimeout(hardTimer)
      }
      hardTimer = setTimeout(
        () => finish('cap'),
        CLAUDE_AGENT_PROMPT_RENDER_TIMEOUT_MS + Math.max(0, ingestDeadlineAt - Date.now())
      )
    }
    // Child work can repaint forever; a composer that keeps showing exactly this paste proves it
    // landed. Only from an empty composer: text already there cannot be told from the new paste.
    let composerProof = false
    let draftRead: Promise<void> | null = null
    let draftMatchedAt: number | null = null
    let draftSettleTimer: NodeJS.Timeout | null = null
    const checkComposerDraft = (): void => {
      if (!composerProof || prompt === undefined || !observedMarker || !ingested || draftRead) {
        return
      }
      // The read waits for the screen model to catch up; typed text then excludes a dim suggestion.
      draftRead = this.readCurrentTerminalWaitScreen(ptyId)
        .then((screen) => {
          if (!composerProof) {
            return
          }
          const typed = screen ? this.readCaughtUpComposerTypedText(ptyId) : null
          if (!isCompleteAgentPromptDraft(typed, prompt)) {
            draftMatchedAt = null
            return
          }
          draftMatchedAt ??= Date.now()
          const settleLeftMs = draftMatchedAt + AGENT_PROMPT_RENDER_DRAFT_SETTLE_MS - Date.now()
          if (settleLeftMs <= 0) {
            finish('draft')
          } else if (!draftSettleTimer) {
            draftSettleTimer = setTimeout(() => {
              draftSettleTimer = null
              checkComposerDraft()
            }, settleLeftMs)
          }
        })
        .catch(() => undefined)
        .finally(() => {
          draftRead = null
        })
    }
    const armIngestTimer = (): void => {
      if (ingested || ingestTimer) {
        return
      }
      ingestTimer = setTimeout(
        () => {
          ingestTimer = null
          ingested = true
          if (observedMarker) {
            armQuietTimer()
            checkComposerDraft()
          }
        },
        Math.max(0, ingestDeadlineAt - Date.now())
      )
    }
    const unsubscribe = this.subscribeToTerminalData(ptyId, (data) => {
      if (!armed || settled) {
        return
      }
      if (!observedMarker) {
        const combined = markerCarry + data
        markerCarry = combined.slice(-(CLAUDE_AGENT_PROMPT_RENDER_MARKER.length - 1))
        if (!combined.includes(CLAUDE_AGENT_PROMPT_RENDER_MARKER)) {
          return
        }
        observedMarker = true
        armHardTimer()
      }
      armQuietTimer()
      checkComposerDraft()
    })
    return {
      arm: () => {
        armed = true
        composerProof = prompt !== undefined && this.readCaughtUpComposerTypedText(ptyId) === ''
        markerCarry = ''
        armIngestTimer()
        armHardTimer()
      },
      wait: () => (settled ? Promise.resolve(settled) : rendered),
      dispose: () => {
        composerProof = false
        unsubscribe()
        clearGateTimers()
      }
    }
  }

  /** The rows around the cursor of a screen model that has caught up on every PTY chunk; null when unknown. */
  protected readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null {
    const state = this.readWholeScreenModel(ptyId)
    return state && state.outputSequence === this.getPtyOutputSequence(ptyId)
      ? state.emulator.getCursorLineContext(rows)
      : null
  }

  /** The user's text in a composer the screen model has fully caught up on; null when unknown. */
  protected readCaughtUpComposerTypedText(ptyId: string): string | null {
    return readTerminalComposerTypedText(this.readCaughtUpCursor(ptyId))
  }

  protected hasUnexpectedLaunchComposerText(
    ptyId: string,
    readScreen?: () => readonly string[] | null
  ): boolean {
    const state = this.readWholeScreenModel(ptyId)
    return hasCachedUnexpectedLaunchComposerText({
      state,
      appliedSize: state?.emulator.getAppliedSize() ?? null,
      ptyOutputSequence: this.getPtyOutputSequence(ptyId),
      awaitingUserInput: this.isPtyAwaitingUserInput(ptyId),
      agent: this.getPaneAgentForTuiIdle(ptyId),
      readScreenLines: () => readScreen?.() ?? this.readRuledScreen(ptyId)?.lines ?? null,
      readTypedText: () => this.readCaughtUpComposerTypedText(ptyId)
    })
  }

  waitForTerminal(
    handle: string,
    options?: {
      condition?: RuntimeTerminalWaitCondition
      timeoutMs?: number
      signal?: AbortSignal
      launchReadiness?: boolean
      acceptsMidTurnInput?: boolean
      outlivesRenderer?: true
    }
  ): Promise<RuntimeTerminalWait> {
    // A slept agent waits as an idle one rather than waking for a read.
    const slept = this.waitForSleptAgent(handle, options)
    if (slept) {
      return slept
    }
    // Switch point: a saved pane main holds with no terminal yet starts first (once, shared).
    const starting = ORCA_LAYOUT_OWNER_IS_MAIN
      ? this.startRestoredHandlePane(handle, options ?? {})
      : null
    if (starting) {
      const startedAt = Date.now()
      return starting.then(async (target) => {
        // The start spent part of the caller's deadline.
        const timeoutMs = options?.timeoutMs
        const left = timeoutMs && timeoutMs > 0 ? timeoutMs - (Date.now() - startedAt) : timeoutMs
        if (timeoutMs && timeoutMs > 0 && left !== undefined && left <= 0) {
          throw new Error('timeout')
        }
        return {
          ...(await this.terminalWait.wait(target, { ...options, timeoutMs: left })),
          handle
        }
      })
    }
    const condition = options?.condition ?? 'exit'
    const timeoutMs = options?.timeoutMs
    const deadline = timeoutMs && timeoutMs > 0 ? Date.now() + timeoutMs : null
    const settled = this.terminalWait.wait(handle, options)
    // Why: Agent Sleep's stop ends the process, not the agent; the handle waits on as a slept agent.
    return condition !== 'exit'
      ? settled
      : settled.then(
          (result) =>
            (result.status === 'exited' &&
              this.waitForSleptAgent(handle, {
                condition,
                signal: options?.signal,
                ...(deadline === null ? {} : { timeoutMs: Math.max(1, deadline - Date.now()) })
              })) ||
            result
        )
  }
}
