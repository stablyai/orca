import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { piRpcDialogPresentation, type PiRpcDialogPresentation } from './rpc-extension-dialogs'
import { PiRpcBackgroundWork } from './background-work/rpc-background-work'
import { PiRpcSubagents } from './rpc-subagents'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'

type Callback = {
  presentation: PiRpcDialogPresentation
  claimed: boolean
  bytes: number
  timer?: ReturnType<typeof setTimeout>
}
const MAX_DIALOGS = 64
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1
const timerDelay = (ms: number): number => (ms > MAX_TIMER_DELAY_MS ? 1 : ms)
const MAX_DIALOG_BYTES = 8 * 1024 * 1024
const DECORATION = new Set(['notify', 'setStatus', 'setWidget', 'setTitle', 'setEditorText'])

export class PiRpcDialogCallbacks {
  private readonly pending = new Map<string, Callback>()
  private pendingBytes = 0
  /** Its frames never reach presentation, the pending cap, or cancelAll at turn end. */
  readonly backgroundWork: PiRpcBackgroundWork
  private readonly subagents: PiRpcSubagents
  constructor(
    private readonly lane: JsonlRpcTimelineLane,
    private readonly send: (frame: JsonlRpcRecord) => Promise<void>,
    private readonly onFailed: (error: Error) => void,
    backgroundWorkDirectory: string | null,
    onChildWork: (evidence: AgentChildWorkEvidence[]) => void
  ) {
    this.backgroundWork = new PiRpcBackgroundWork(backgroundWorkDirectory)
    this.subagents = new PiRpcSubagents(onChildWork)
  }

  /** A kept agent's latest status lines, sent before an earlier app's attach acked them. */
  restore(frame: JsonlRpcRecord): void {
    this.backgroundWork.restore(frame)
    this.subagents.receive(frame)
  }

  /** Subagents the roster still shows running. */
  liveSubagents(): string[] {
    return this.subagents.liveIds()
  }

  /** The child exited: its dialogs and any probe awaiting an answer can never be answered. */
  close(): void {
    this.cancelAll()
    this.backgroundWork.end()
    this.subagents.end()
  }

  receive(frame: JsonlRpcRecord): void {
    if (this.backgroundWork.receive(frame) || this.subagents.receive(frame)) {
      return
    }
    if (typeof frame.method === 'string' && DECORATION.has(frame.method)) {
      return
    }
    const presentation = piRpcDialogPresentation(frame)
    if (!presentation) {
      if (typeof frame.id === 'string' || typeof frame.id === 'number') {
        void this.send({ type: 'extension_ui_response', id: frame.id, cancelled: true }).catch(
          (error: unknown) =>
            this.onFailed(error instanceof Error ? error : new Error(String(error)))
        )
      }
      return
    }
    const key = String(presentation.id)
    // A kept agent's waiting dialog is sent again on reattach; the row already shows it.
    if (this.pending.get(key)?.presentation.id === presentation.id) {
      return
    }
    const bytes = Buffer.byteLength(JSON.stringify(presentation.body))
    if (this.pending.has(key) || bytes > MAX_DIALOG_BYTES) {
      throw new Error('Pi dialog identity or capacity violation')
    }
    // Pi may have dropped older ones without a word (a kept agent's replayed questions keep no
    // age): the oldest unclaimed goes, cancelled, rather than the chat.
    for (const [oldest, held] of this.pending) {
      if (this.pending.size < MAX_DIALOGS && this.pendingBytes + bytes <= MAX_DIALOG_BYTES) {
        break
      }
      if (!held.claimed) {
        this.withdraw(oldest, held)
      }
    }
    // Only answers being written are left, and they stay: this question is cancelled instead.
    if (this.pending.size >= MAX_DIALOGS || this.pendingBytes + bytes > MAX_DIALOG_BYTES) {
      void this.send({ type: 'extension_ui_response', id: presentation.id, cancelled: true }).catch(
        (error: unknown) => this.onFailed(error instanceof Error ? error : new Error(String(error)))
      )
      return
    }
    const callback: Callback = { presentation, claimed: false, bytes }
    this.pending.set(key, callback)
    this.pendingBytes += bytes
    // Pi drops a question its timeout ends without a word; the chat lets it go then too.
    if (typeof frame.timeout === 'number' && frame.timeout > 0) {
      callback.timer = setTimeout(() => {
        if (this.pending.get(key) === callback && !callback.claimed) {
          this.forget(key, callback)
          this.lane.apply([{ type: 'request.withdrawn', request: key }])
        }
        // Pi's own timer is Node's, which runs a delay past its limit after 1 ms.
      }, timerDelay(frame.timeout))
      callback.timer.unref?.()
    }
    this.lane.apply([{ type: 'request.open', request: key, body: presentation.body }])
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
      this.forget(key, callback)
    } catch (error) {
      callback.claimed = false
      throw error
    }
  }

  /** Withdrawn from the chat, and cancelled for Pi in case it still waits. */
  private withdraw(key: string, callback: Callback): void {
    this.forget(key, callback)
    this.lane.apply([{ type: 'request.withdrawn', request: key }])
    void this.send({
      type: 'extension_ui_response',
      id: callback.presentation.id,
      cancelled: true
    }).catch(() => {})
  }

  private forget(key: string, callback: Callback): void {
    clearTimeout(callback.timer)
    this.pending.delete(key)
    this.pendingBytes -= callback.bytes
  }

  cancelAll(): void {
    for (const [key, callback] of this.pending) {
      clearTimeout(callback.timer)
      this.lane.apply([{ type: 'request.withdrawn', request: key }])
      void this.send({
        type: 'extension_ui_response',
        id: callback.presentation.id,
        cancelled: true
      }).catch(() => {})
    }
    this.pending.clear()
    this.pendingBytes = 0
  }
}
