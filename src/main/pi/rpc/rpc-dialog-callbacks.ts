import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { ProviderTimelineWithdrawalCause } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { placePiRpcNotice, type PiRpcNoticeTurns } from './rpc-idle-rows'
import { piRpcDialogPresentation, type PiRpcDialogPresentation } from './rpc-extension-dialogs'
import { PiRpcBackgroundWork } from './background-work/rpc-background-work'
import {
  PI_RPC_BACKGROUND_COMMANDS_CHANNEL,
  PI_RPC_SUBAGENTS_CHANNEL,
  PiRpcChildWorkRoster
} from './rpc-child-work-roster'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'

type Callback = { presentation: PiRpcDialogPresentation; claimed: boolean; bytes: number }
const DECORATION = new Set([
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
    private readonly onChildWork: (evidence: AgentChildWorkEvidence[]) => void,
    private readonly turns: PiRpcNoticeTurns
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
    const id = typeof frame.id === 'string' || typeof frame.id === 'number' ? frame.id : null
    if (frame.method === 'notify') {
      this.showNotice(frame, id)
      return
    }
    if (typeof frame.method === 'string' && DECORATION.has(frame.method)) {
      return
    }
    if (id !== null && this.pending.has(String(id))) {
      throw new Error('Pi dialog identity or capacity violation')
    }
    if (this.pending.size >= PI_RPC_MAX_PENDING_DIALOGS) {
      if (id !== null) {
        this.refuseDialog(id)
      }
      return
    }
    const frameBytes = Buffer.byteLength(JSON.stringify(frame))
    if (
      frameBytes > PI_RPC_MAX_DIALOG_BYTES ||
      this.pendingBytes + frameBytes > PI_RPC_MAX_PENDING_DIALOG_BYTES
    ) {
      if (id !== null) {
        this.refuseDialog(id)
      }
      return
    }
    const presentation = piRpcDialogPresentation(frame)
    if (!presentation) {
      if (id !== null) {
        void this.send({ type: 'extension_ui_response', id, cancelled: true }).catch(
          (error: unknown) =>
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
      this.refuseDialog(presentation.id)
      return
    }
    this.pending.set(key, { presentation, claimed: false, bytes })
    this.pendingBytes += bytes
    this.lane.apply([{ type: 'request.open', request: key, body: presentation.body }])
  }

  /** `/mcp` and the like report only via notify (no reply); Pi's frame id keeps a replay on its row. */
  private showNotice(frame: JsonlRpcRecord, id: string | number | null): void {
    const text = typeof frame.message === 'string' ? frame.message.trimEnd() : ''
    if (id === null || !text || Buffer.byteLength(text) > PI_RPC_MAX_DIALOG_BYTES) {
      return
    }
    const type = frame.notifyType
    const tone = type === 'warning' || type === 'error' ? type : 'notice'
    placePiRpcNotice(
      [{ type: 'item.close', item: `pi-notify:${id}`, body: { kind: 'status', tone, text } }],
      this.turns,
      this.lane
    )
  }

  private refuseDialog(id: string | number): void {
    void this.send({ type: 'extension_ui_response', id, cancelled: true }).catch((error: unknown) =>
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
            text: 'Pi requested a dialog that was too large or exceeded the open dialog limit, so Orca cancelled it.'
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
    try {
      await commit()
      if (this.pending.get(key) !== callback) {
        throw new AgentSessionPromptUnavailableError(itemId)
      }
      if (answer) {
        await this.send({ type: 'extension_ui_response', id: callback.presentation.id, ...reply })
      }
      // cancelAll() during send already dropped this callback; key may now hold a new dialog.
      if (this.pending.get(key) === callback) {
        this.pending.delete(key)
        this.pendingBytes -= callback.bytes
      }
    } catch (error) {
      callback.claimed = false
      throw error
    }
  }

  /** No `cause` when Orca cannot yet tell why the dialogs end: they record `aborted`. */
  cancelAll(cause?: ProviderTimelineWithdrawalCause): void {
    for (const [key, callback] of this.pending) {
      this.lane.apply([{ type: 'request.withdrawn', request: key, ...(cause ? { cause } : {}) }])
      void this.send({
        type: 'extension_ui_response',
        id: callback.presentation.id,
        cancelled: true
      }).catch(() => {})
    }
    this.pending.clear()
    this.pendingBytes = 0
    this.refusedNoticeScope = null
  }
}
