import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { HOST_COPY } from '../../../shared/host-copy/host-copy'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { ProviderTimelineWithdrawalCause } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { piRpcDialogPresentation, type PiRpcDialogPresentation } from './rpc-extension-dialogs'
import { PiRpcBackgroundWork } from './background-work/rpc-background-work'
import {
  PI_RPC_BACKGROUND_COMMANDS_CHANNEL,
  PI_RPC_SUBAGENTS_CHANNEL,
  PiRpcChildWorkRoster
} from './rpc-child-work-roster'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'

type Callback = {
  presentation: PiRpcDialogPresentation
  claimed: boolean
  bytes: number
  timer?: ReturnType<typeof setTimeout>
}
const DECORATION = new Set([
  'notify',
  'setStatus',
  'setWidget',
  'setTitle',
  'setEditorText',
  'set_editor_text'
])
/** App dialog caps stay at half the daemon's (64 dialogs / 4 MiB) so an open dialog is never evicted behind the UI. */
export const PI_RPC_MAX_DIALOG_BYTES = 512 * 1024
export const PI_RPC_MAX_PENDING_DIALOGS = 32
export const PI_RPC_MAX_PENDING_DIALOG_BYTES = 512 * 1024

export class PiRpcDialogCallbacks {
  private readonly pending = new Map<string, Callback>()
  private pendingBytes = 0
  private refusedNoticeScope: string | null = null
  /** Its frames never reach presentation, the pending cap, or cancelAll at turn end. */
  readonly backgroundWork: PiRpcBackgroundWork
  private readonly childWork: PiRpcChildWorkRoster[]
  constructor(
    private readonly lane: JsonlRpcTimelineLane,
    private readonly send: (frame: JsonlRpcRecord) => Promise<void>,
    private readonly onFailed: (error: Error) => void,
    backgroundWorkDirectory: string | null,
    private readonly onChildWork: (evidence: AgentChildWorkEvidence[]) => void
  ) {
    this.backgroundWork = new PiRpcBackgroundWork(backgroundWorkDirectory)
    this.childWork = [PI_RPC_SUBAGENTS_CHANNEL, PI_RPC_BACKGROUND_COMMANDS_CHANNEL].map(
      (channel) => new PiRpcChildWorkRoster(onChildWork, channel)
    )
  }

  get hasPending(): boolean {
    return this.pending.size > 0
  }

  liveSubagents(): string[] {
    return this.childWork[0]?.liveIds() ?? []
  }

  liveCommands(): string[] {
    return this.childWork[1]?.liveIds() ?? []
  }

  /** The child exited: its dialogs and any probe awaiting an answer can never be answered. */
  close(): void {
    this.cancelAll('agentEnded')
    this.backgroundWork.end()
    let hadLive = false
    for (const roster of this.childWork) {
      hadLive = roster.clear() || hadLive
    }
    if (hadLive) {
      this.onChildWork([{ type: 'session-ended', observedAt: Date.now() }])
    }
  }

  receive(frame: JsonlRpcRecord): void {
    if (
      this.backgroundWork.receive(frame) ||
      this.childWork.some((roster) => roster.receive(frame))
    ) {
      return
    }
    if (typeof frame.method === 'string' && DECORATION.has(frame.method)) {
      return
    }
    const id = typeof frame.id === 'string' || typeof frame.id === 'number' ? frame.id : null
    if (id !== null && this.pending.has(String(id))) {
      throw new Error('Pi dialog identity or capacity violation')
    }
    if (this.pending.size >= PI_RPC_MAX_PENDING_DIALOGS) {
      if (id !== null) {
        this.refuseDialog(
          id,
          frame.type === 'tool_approval_request'
            ? 'tool_approval_response'
            : 'extension_ui_response'
        )
      }
      return
    }
    const frameBytes = Buffer.byteLength(JSON.stringify(frame))
    if (
      frameBytes > PI_RPC_MAX_DIALOG_BYTES ||
      this.pendingBytes + frameBytes > PI_RPC_MAX_PENDING_DIALOG_BYTES
    ) {
      if (id !== null) {
        this.refuseDialog(
          id,
          frame.type === 'tool_approval_request'
            ? 'tool_approval_response'
            : 'extension_ui_response'
        )
      }
      return
    }
    const presentation = piRpcDialogPresentation(frame)
    if (!presentation) {
      if (id !== null) {
        const responseType =
          frame.type === 'tool_approval_request'
            ? 'tool_approval_response'
            : 'extension_ui_response'
        void this.send({ type: responseType, id, cancelled: true }).catch((error: unknown) =>
          this.onFailed(error instanceof Error ? error : new Error(String(error)))
        )
      }
      return
    }
    const key = String(presentation.id)
    const bytes = Math.max(frameBytes, Buffer.byteLength(JSON.stringify(presentation.body)))
    if (
      bytes > PI_RPC_MAX_DIALOG_BYTES ||
      this.pendingBytes + bytes > PI_RPC_MAX_PENDING_DIALOG_BYTES
    ) {
      this.refuseDialog(presentation.id, presentation.responseType)
      return
    }
    const callback: Callback = { presentation, claimed: false, bytes }
    const scheduleTimeout = (targetTimeMs: number) => {
      const remainingMs = targetTimeMs - Date.now()
      if (remainingMs <= 0) {
        if (this.pending.get(key) !== callback || callback.claimed) {
          return
        }
        this.pending.delete(key)
        this.pendingBytes -= callback.bytes
        this.lane.apply([{ type: 'request.withdrawn', request: key }])
        return
      }
      const delay = Math.min(2_147_483_647, remainingMs)
      callback.timer = setTimeout(() => {
        scheduleTimeout(targetTimeMs)
      }, delay)
      callback.timer.unref()
    }
    const resetTimer = () => {
      if (presentation.timeoutMs !== undefined && Number.isFinite(presentation.timeoutMs)) {
        const targetTimeMs = Date.now() + Math.max(1, presentation.timeoutMs)
        scheduleTimeout(targetTimeMs)
      }
    }
    resetTimer()
    this.pending.set(key, callback)
    this.pendingBytes += bytes
    this.lane.apply([{ type: 'request.open', request: key, body: presentation.body }])
  }

  private refuseDialog(
    id: string | number,
    responseType: 'extension_ui_response' | 'tool_approval_response' = 'extension_ui_response'
  ): void {
    void this.send({ type: responseType, id, cancelled: true }).catch((error: unknown) =>
      this.onFailed(error instanceof Error ? error : new Error(String(error)))
    )
    const scope = this.lane.openTurnId ?? 'session'
    if (this.refusedNoticeScope !== scope) {
      this.refusedNoticeScope = scope
      this.lane.apply([
        {
          type: 'item.close',
          item: `dialog-too-large:${scope}`,
          body: {
            kind: 'status',
            tone: 'warning',
            text: HOST_COPY.piDialogTooLarge
          }
        }
      ])
    }
  }

  async respond(
    itemId: string,
    response: AgentSessionPromptResponse | null,
    commit: () => Promise<void>,
    answer = true
  ): Promise<void> {
    const entry = [...this.pending].find(([key]) => this.lane.isRequestRow(itemId, key))
    if (!entry || entry[1].claimed) {
      throw new AgentSessionPromptUnavailableError(itemId)
    }
    const [key, callback] = entry
    let reply: Record<string, unknown>
    try {
      reply = callback.presentation.reply(response)
    } catch (error) {
      throw new AgentSessionPromptAnswerRejectedError(
        error instanceof Error ? error.message : 'Invalid Pi dialog answer'
      )
    }
    callback.claimed = true
    clearTimeout(callback.timer)
    try {
      await commit()
      if (this.pending.get(key) !== callback) {
        throw new AgentSessionPromptUnavailableError(itemId)
      }
      if (answer) {
        await this.send({
          type: callback.presentation.responseType ?? 'extension_ui_response',
          id: callback.presentation.id,
          ...reply
        })
      }
      // cancelAll() during send already dropped this callback; key may now hold a new dialog.
      if (this.pending.get(key) === callback) {
        this.pending.delete(key)
        this.pendingBytes -= callback.bytes
      }
    } catch (error) {
      callback.claimed = false
      if (this.pending.get(key) === callback && callback.presentation.timeoutMs !== undefined && Number.isFinite(callback.presentation.timeoutMs)) {
        const targetTimeMs = Date.now() + Math.max(1, callback.presentation.timeoutMs)
        const scheduleRetryTimeout = (targetMs: number) => {
          const remainingMs = targetMs - Date.now()
          if (remainingMs <= 0) {
            if (this.pending.get(key) !== callback || callback.claimed) {
              return
            }
            this.pending.delete(key)
            this.pendingBytes -= callback.bytes
            this.lane.apply([{ type: 'request.withdrawn', request: key }])
            return
          }
          const delay = Math.min(2_147_483_647, remainingMs)
          callback.timer = setTimeout(() => {
            scheduleRetryTimeout(targetMs)
          }, delay)
          callback.timer.unref()
        }
        scheduleRetryTimeout(targetTimeMs)
      }
      throw error
    }
  }

  /** No `cause` when Orca cannot yet tell why the dialogs end: they record `aborted`. */
  cancelAll(cause?: ProviderTimelineWithdrawalCause): void {
    for (const [key, callback] of this.pending) {
      clearTimeout(callback.timer)
      this.lane.apply([{ type: 'request.withdrawn', request: key, ...(cause ? { cause } : {}) }])
      void this.send({
        type: callback.presentation.responseType ?? 'extension_ui_response',
        id: callback.presentation.id,
        cancelled: true
      }).catch(() => {})
    }
    this.pending.clear()
    this.pendingBytes = 0
    this.refusedNoticeScope = null
  }
}
