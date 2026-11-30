// A terminal in a teammate's workspace, as the owner views it: attached to their PTY on this host
// through the preview channel, never spawned or restarted from here. Viewing leaves its size alone;
// the first key typed claims this pane's size (the paired-terminal rule), and leaving releases it.
import { translate } from '@/i18n/i18n'
import { isDrivingInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import {
  TERMINAL_PREVIEW_RESYNC_RETRY_MS,
  type TerminalPreviewSnapshot
} from '../../../../../../shared/terminal/replay/terminal-preview'
import type { PtyTransport } from '../pty-transport-types'

const notRunning = (): string =>
  translate('bots.people.terminalNotRunning', 'This terminal is no longer running.')

type Callbacks = Parameters<PtyTransport['attach']>[0]['callbacks']

function snapshotAnsi(snapshot: TerminalPreviewSnapshot): string {
  return `${snapshot.scrollbackAnsi ?? ''}${snapshot.data}`
}

export function createTeammateViewPtyTransport(): PtyTransport {
  const api = window.api.terminalPreview
  let ptyId: string | null = null
  let callbacks: Callbacks = {}
  let connected = false
  let claimed = false
  let size: { cols: number; rows: number } | null = null
  let generation = 0
  let stopData: (() => void) | null = null
  let retry: ReturnType<typeof setTimeout> | null = null

  const claimSize = (): void => {
    if (ptyId && claimed && size) {
      void api.fit(ptyId, size.cols, size.rows).catch(() => undefined)
    }
  }

  const clearRetry = (): void => {
    if (retry) {
      clearTimeout(retry)
      retry = null
    }
  }

  const open = (id: string): void => {
    clearRetry()
    const current = ++generation
    void api.connect(id, { scrollbackRows: 1000 }).then(
      ({ snapshot, replay, resyncRequired }) => {
        if (current !== generation) {
          return
        }
        if (!snapshot) {
          callbacks.onError?.(notRunning())
          return
        }
        callbacks.onReplayData?.(snapshotAnsi(snapshot), {
          clearBeforeReplay: true,
          snapshotCols: snapshot.cols,
          snapshotRows: snapshot.rows,
          ...(snapshot.pendingEscapeTailAnsi
            ? { pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi }
            : {}),
          ...(snapshot.seq !== undefined ? { snapshotSeq: snapshot.seq } : {}),
          ...(snapshot.kittyKeyboardFlags !== undefined
            ? { kittyKeyboardFlags: snapshot.kittyKeyboardFlags }
            : {})
        })
        for (const chunk of replay) {
          callbacks.onData?.(chunk.data)
        }
        if (!connected) {
          connected = true
          callbacks.onConnect?.()
        }
        // Output overflowed the capture and main sends nothing more until read again, as a busy
        // agent's screen does: read again shortly.
        if (resyncRequired && !retry) {
          retry = setTimeout(() => {
            retry = null
            if (current === generation) {
              open(id)
            }
          }, TERMINAL_PREVIEW_RESYNC_RETRY_MS)
        }
      },
      () => {
        if (current === generation) {
          callbacks.onError?.(notRunning())
        }
      }
    )
  }

  const release = (): void => {
    generation += 1
    clearRetry()
    stopData?.()
    stopData = null
    if (ptyId) {
      void api.unsubscribe(ptyId).catch(() => undefined)
    }
    connected = false
    claimed = false
  }

  // As on a paired terminal: a query reply or focus report is written, but only driving input (a
  // keystroke, a paste) claims this window's size.
  const write = (data: string, claims: boolean): boolean => {
    if (!ptyId) {
      return false
    }
    if (claims && !claimed) {
      claimed = true
      claimSize()
    }
    void api.input(ptyId, data).catch(() => undefined)
    return true
  }

  return {
    connect: () => {
      // Nothing starts in someone else's workspace from here.
      throw new Error('teammate_view_attach_only')
    },
    attach: ({ existingPtyId, cols, rows, callbacks: next }) => {
      release()
      ptyId = existingPtyId
      callbacks = next
      if (cols && rows) {
        size = { cols, rows }
      }
      stopData = api.onData((payload) => {
        if (payload.ptyId !== ptyId) {
          return
        }
        if (payload.type === 'resync') {
          open(payload.ptyId)
          return
        }
        callbacks.onData?.(payload.data)
        void api.ack(payload.ptyId, payload.bytes).catch(() => undefined)
      })
      open(existingPtyId)
    },
    disconnect: release,
    detach: release,
    destroy: release,
    sendInput: (data, inputKind) => write(data, isDrivingInputKind(inputKind)),
    // Query replies, sent at once so a program reading in raw mode sees them in time.
    sendInputImmediate: (data) => write(data, false),
    resize: (cols, rows) => {
      size = { cols, rows }
      claimSize()
      return true
    },
    isConnected: () => connected,
    getPtyId: () => ptyId
  }
}
