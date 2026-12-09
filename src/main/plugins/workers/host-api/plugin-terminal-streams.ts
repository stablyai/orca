import {
  PLUGIN_TERMINAL_STREAM_LIMIT,
  type PluginTerminalStreamMessage
} from '../../../../shared/plugins/workers/plugin-host-api-terminal-stream'
import { createTerminalOutputBatcher } from '../../../runtime/rpc/methods/terminal/terminal-output-batcher'
import { getOutputAfterSnapshotSeq } from '../../../runtime/rpc/methods/terminal/terminal-stream-replay'
import type { TerminalOutputChunk } from '../../../runtime/rpc/methods/terminal/terminal-stream-types'
import type { TerminalOutputMeta } from '../../../runtime/rpc/terminal/terminal-output-frame-chunks'
import {
  PluginHostCallError,
  type PluginHostCallScope,
  type PluginTerminalStreamChannel
} from './plugin-host-call-scope'
import { pluginRuntimeFailure } from './plugin-host-runtime-call'

type TerminalSize = { cols: number; rows: number }
export type PluginTerminalScreen = TerminalSize & { ansi: string; seq?: number }

/** Main's terminal output as plugins read it. Passive: it never sizes, shows or answers for a terminal. */
export type PluginTerminalOutputSource = {
  /** The live PTY behind a terminal id, or null; throws while the runtime cannot tell. */
  ptyFor(terminalId: string): string | null
  /** The screen and recent history; null when there is no screen model to read. */
  screen(ptyId: string): Promise<PluginTerminalScreen | null>
  size(ptyId: string): TerminalSize | null
  /** Live output, resizes and exit (which fires at once for an exited PTY); returns the unsubscribe.
   *  The screen stays readable through an exit until then. */
  watch(
    ptyId: string,
    listener: {
      data(data: string, meta?: TerminalOutputMeta): void
      resize(size: TerminalSize): void
      exit(): void
    }
  ): () => void
}

// Unacked output past these drops live output until the worker catches up, then resyncs it.
const MAX_UNACKED_CHARS = 1024 * 1024
const MAX_UNACKED_MESSAGES = 256
// Output held while a snapshot is taken; past it, the stream resyncs once that snapshot is taken.
const MAX_HELD_CHARS = 256 * 1024

/** Each worker's open streams by terminal id, as their close functions. */
const streamsByChannel = new WeakMap<PluginTerminalStreamChannel, Map<string, () => void>>()

export function pluginTerminalScreenUnavailable(): PluginHostCallError {
  return new PluginHostCallError('unavailable', "this terminal's screen cannot be read now")
}

/** The screen, with runtime refusals as plugins see them. */
export function readPluginTerminalScreen(
  source: PluginTerminalOutputSource,
  ptyId: string
): Promise<PluginTerminalScreen | null> {
  return source.screen(ptyId).catch((error: unknown) => {
    throw pluginRuntimeFailure(error)
  })
}

/** Stops a worker's stream of `terminalId`, if it has one. */
export function unsubscribePluginTerminal(
  channel: PluginTerminalStreamChannel,
  terminalId: string
): void {
  streamsByChannel.get(channel)?.get(terminalId)?.()
}

/**
 * Starts (or restarts) a worker's stream of one terminal. Resolves once its first snapshot is
 * sent, so the worker's listeners hear it before `terminal.subscribe` answers.
 */
export async function subscribePluginTerminal(input: {
  source: PluginTerminalOutputSource
  channel: PluginTerminalStreamChannel
  terminalId: string
  ptyId: string
  scope: PluginHostCallScope
}): Promise<void> {
  const { source, channel, terminalId, ptyId, scope } = input
  const streams = streamsByChannel.get(channel) ?? new Map<string, () => void>()
  streamsByChannel.set(channel, streams)
  streams.get(terminalId)?.()
  if (streams.size >= PLUGIN_TERMINAL_STREAM_LIMIT) {
    throw new PluginHostCallError(
      'action_failed',
      `a worker streams at most ${PLUGIN_TERMINAL_STREAM_LIMIT} terminals at once; unsubscribe one first`
    )
  }

  let closed = false
  // Until the first snapshot is sent; `watch` may report an exit at once.
  let snapshotting = true
  let dropping = false
  let exitPending = false
  let finalScreen: Promise<PluginTerminalScreen | null> | null = null
  let held: TerminalOutputChunk[] = []
  let heldChars = 0
  let unackedChars = 0
  let unackedMessages = 0
  let lastSize: TerminalSize | null = null

  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    stopWatching()
    batcher.dispose()
    lease?.close()
    if (streams.get(terminalId) === close) {
      streams.delete(terminalId)
    }
  }
  const lease = channel.open(close)
  if (!lease) {
    throw new PluginHostCallError('unavailable', 'the worker is stopping')
  }

  const send = (message: PluginTerminalStreamMessage, chars = 0): void => {
    unackedChars += chars
    unackedMessages += 1
    channel.send(message, () => {
      unackedChars -= chars
      unackedMessages -= 1
      if (dropping && !snapshotting && unackedMessages === 0 && !closed) {
        void resync()
      }
    })
  }
  // Why also on output: a pane resize in Orca's window raises no runtime event; the output after it does.
  const noteSize = (size: TerminalSize | null): void => {
    if (!size || (size.cols === lastSize?.cols && size.rows === lastSize.rows)) {
      return
    }
    // Output from before the resize goes first.
    batcher.flush()
    if (!dropping) {
      lastSize = size
      send({ type: 'resize', terminalId, cols: size.cols, rows: size.rows })
    }
  }
  const batcher = createTerminalOutputBatcher((data) => {
    if (closed || dropping) {
      return
    }
    // Why only with something unacked: that ack is what starts the resync.
    if (
      unackedMessages > 0 &&
      (unackedChars + data.length > MAX_UNACKED_CHARS || unackedMessages >= MAX_UNACKED_MESSAGES)
    ) {
      dropping = true
      return
    }
    send({ type: 'data', terminalId, data }, data.length)
  }, 'background')
  const deferExit = (): void => {
    exitPending = true
    // Read at the exit: after it, the id can pass to a replacement PTY before the worker catches up.
    if (!finalScreen) {
      finalScreen = readPluginTerminalScreen(source, ptyId)
      finalScreen.catch(() => undefined)
    }
  }
  const finish = (): void => {
    batcher.flush()
    // A stream that dropped output resyncs first, so the worker ends on the final screen.
    if (dropping) {
      deferExit()
      return
    }
    send({ type: 'exit', terminalId })
    close()
  }

  async function resync(initial = false): Promise<void> {
    snapshotting = true
    dropping = false
    held = []
    heldChars = 0
    let screen: PluginTerminalScreen | null
    try {
      scope.assertActive()
      // Why not on a resync: a blank screen the worker is told to start over from beats a frozen one.
      screen = await (finalScreen ?? readPluginTerminalScreen(source, ptyId)).catch(
        (error: unknown) => {
          if (initial) {
            throw error
          }
          return null
        }
      )
      screen ??= lastSize ? { ansi: '', ...lastSize } : null
      if (!screen) {
        throw pluginTerminalScreenUnavailable()
      }
    } catch (error) {
      close()
      if (initial) {
        throw error
      }
      return
    }
    if (closed) {
      return
    }
    // A cancelled call's answer never arrives, so no stream may outlive it.
    if (initial && scope.signal?.aborted) {
      close()
      throw new PluginHostCallError('cancelled', 'terminal.subscribe was cancelled')
    }
    // Snapshots are always sent: the worker's ack of one is what ends a resync.
    lastSize = { cols: screen.cols, rows: screen.rows }
    send({ type: 'snapshot', terminalId, ...lastSize, ansi: screen.ansi }, screen.ansi.length)
    snapshotting = false
    const pending = held
    held = []
    heldChars = 0
    if (!dropping) {
      noteSize(source.size(ptyId))
      for (const chunk of pending) {
        const after = getOutputAfterSnapshotSeq(chunk, screen.seq)
        if (after) {
          batcher.push(after.data, after.meta)
        }
      }
    }
    if (exitPending) {
      finish()
    }
  }

  streams.set(terminalId, close)
  const stopWatching = source.watch(ptyId, {
    data(data, meta) {
      if (closed || dropping) {
        return
      }
      if (!snapshotting) {
        noteSize(source.size(ptyId))
        batcher.push(data, meta)
        return
      }
      heldChars += data.length
      if (heldChars > MAX_HELD_CHARS) {
        held = []
        dropping = true
        return
      }
      held.push({ data, bytes: data.length, meta })
    },
    resize(size) {
      if (!closed && !snapshotting && !dropping) {
        noteSize(size)
      }
    },
    exit() {
      if (closed) {
        return
      }
      if (snapshotting) {
        deferExit()
      } else {
        finish()
      }
    }
  })
  await resync(true)
}
