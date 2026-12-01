import { decodeTerminalStreamJson } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { TerminalMultiplexSubscribeFrame } from './stream-schemas'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { resolveMultiplexSubscribePty } from './terminal-multiplex-subscribe-resolution'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import { activateMultiplexStream } from './terminal-multiplex-live-stream'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import { sendCompletedTerminalSnapshot, programExitMetadata } from './terminal-subscribe-completed'

export function installMultiplexSubscribeFrame(state: TerminalMultiplexConnection): void {
  state.handleSubscribeFrame = async (payload) => {
    const raw = decodeTerminalStreamJson<unknown>(payload)
    const parsed = TerminalMultiplexSubscribeFrame.safeParse(raw)
    if (!parsed.success) {
      return
    }
    const request = parsed.data
    const resolution = resolveMultiplexSubscribePty(state, request)
    const ptyId =
      typeof resolution === 'string' || resolution === null ? resolution : await resolution
    if (!ptyId) {
      return
    }
    // A finished program pane: its kept last screen is the stream's one snapshot, then `end`.
    // Ordinary panes skip this without yielding, so their subscribe ordering is unchanged.
    const completed = state.runtime.programPaneHasExited(ptyId)
      ? await state.runtime.settledCompletedProgramOutput(ptyId)
      : null
    if (completed) {
      // The connection closed, or a newer subscribe took this stream ID, while the screen settled.
      if (state.closed || state.streams.has(request.streamId)) {
        return
      }
      state.emit({
        type: 'subscribed',
        streamId: request.streamId,
        terminal: request.terminal,
        cols: completed.cols,
        rows: completed.rows,
        ...programExitMetadata(completed)
      })
      sendCompletedTerminalSnapshot(
        (opcode, bytes) => state.sendFrame(request.streamId, opcode, bytes),
        completed
      )
      state.emit({
        type: 'end',
        streamId: request.streamId,
        verdict: 'exited',
        ...programExitMetadata(completed)
      })
      return
    }
    const incarnationId = state.runtime.getPtyExecutionHostMetadata(ptyId).incarnationId
    let stream: TerminalMultiplexStream | null = null
    let installedStream: TerminalMultiplexStream | null = null
    try {
      stream = await initializeMultiplexStream(state, request, ptyId, (installed) => {
        installedStream = installed
      })
    } catch (error) {
      if (!installedStream) {
        throw error
      }
      if (state.streams.get(request.streamId) !== installedStream) {
        return
      }
      state.detachStream(request.streamId, null)
      state.sendStreamError(
        request.streamId,
        error instanceof Error ? error.message : String(error)
      )
      state.emit({ type: 'end', streamId: request.streamId })
      return
    }
    if (!stream) {
      return
    }
    try {
      const published = await publishMultiplexInitialSnapshot(state, request, stream, incarnationId)
      if (!published) {
        return
      }
      activateMultiplexStream(state, request, stream, published)
    } catch (error) {
      // A successor may already own the reused stream ID; never tear it down here.
      if (state.streams.get(request.streamId) !== stream) {
        return
      }
      state.detachStream(request.streamId, null)
      state.sendStreamError(
        request.streamId,
        error instanceof Error ? error.message : String(error)
      )
      state.emit({ type: 'end', streamId: request.streamId })
    }
  }
}
