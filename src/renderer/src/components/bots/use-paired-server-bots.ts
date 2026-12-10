import { useEffect, useState, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { callBotRpc } from '@/lib/bot-hosts'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  PAIRED_SERVER_BOTS_METHOD,
  pairedServerBotsToShow,
  type PairedServerBotsAnswer,
  type PairedServerBotsView
} from '../../../../shared/bots/paired-server-bots'

// A paired server's bots send this window no change events, so they are re-read on this beat.
const REREAD_MS = 60_000
// The server's own changes can come in bursts; each asks its paired servers, so at most this often.
const MIN_GAP_MS = 5_000
const NONE: PairedServerBotsView[] = []

const readLiveHostKey = (): string => readLiveBotHostIds().join('\n')

function isAnswer(value: unknown): value is PairedServerBotsAnswer {
  return (
    typeof value === 'object' &&
    value !== null &&
    'runtimeId' in value &&
    typeof value.runtimeId === 'string' &&
    'servers' in value &&
    Array.isArray(value.servers)
  )
}

/**
 * In a paired web window, the bots on the servers its server is paired to: this window can't reach
 * them, so each is read through the server it is connected to. Empty in the desktop app, which
 * reaches every paired server itself.
 */
export function usePairedServerBots(): PairedServerBotsView[] {
  const webClient = isPairedWebClientWindow()
  const hostKey = useSyncExternalStore(subscribeToBotChanges, readLiveHostKey)
  const [shown, setShown] = useState<PairedServerBotsView[]>(NONE)
  useEffect(() => {
    const hostIds = webClient && hostKey ? [...readLiveBotHostIds()] : []
    if (hostIds.length === 0) {
      setShown(NONE)
      return
    }
    // Only the newest read lands, and none after unmount.
    const reads = { latest: 0, lastAt: 0, stopped: false }
    const read = (): void => {
      reads.lastAt = Date.now()
      reads.latest += 1
      const current = reads.latest
      void Promise.all(
        hostIds.map((hostId) =>
          callBotRpc<unknown>({ hostId }, PAIRED_SERVER_BOTS_METHOD, undefined, {
            background: true
          })
            .then((answer) => (isAnswer(answer) ? [{ hostId, answer }] : []))
            // An older server has no such read; it lists its own bots only.
            .catch(() => [])
        )
      ).then((answers) => {
        if (!reads.stopped && current === reads.latest) {
          setShown(pairedServerBotsToShow(answers.flat()))
        }
      })
    }
    read()
    const stopTimer = installWindowVisibilityInterval({
      run: read,
      intervalMs: REREAD_MS,
      slowWhileUnfocused: true
    })
    const stopListening = onBotsChanged((hostId) => {
      if (hostIds.includes(hostId) && Date.now() - reads.lastAt >= MIN_GAP_MS) {
        read()
      }
    })
    return () => {
      reads.stopped = true
      stopTimer()
      stopListening()
    }
  }, [webClient, hostKey])
  return shown
}
