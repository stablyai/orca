import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { callBotRpc } from '@/lib/bot-hosts'
import {
  readBotHostIds,
  readLiveBotHostIds,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  parseRelayedWslHostEnvironmentId,
  toRelayedWslHostEnvironmentId
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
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
const readListedHostKey = (): string => readBotHostIds().join('\n')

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
 * In a paired web window, fallback read-only bots on servers its server is paired to when those
 * servers aren't already listed interactively via the client relay. Empty in the desktop app.
 */
export function usePairedServerBots(): PairedServerBotsView[] {
  const webClient = isPairedWebClientWindow()
  const hostKey = useSyncExternalStore(subscribeToBotChanges, readLiveHostKey)
  const listedHostKey = useSyncExternalStore(subscribeToBotChanges, readListedHostKey)
  const [shown, setShown] = useState<PairedServerBotsView[]>(NONE)
  useEffect(() => {
    const hostIds =
      webClient && hostKey
        ? readLiveBotHostIds().filter((hostId) => {
            const parsed = parseExecutionHostId(hostId)
            return (
              parsed?.kind !== 'runtime' ||
              parseRelayedWslHostEnvironmentId(parsed.environmentId) === null
            )
          })
        : []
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
  return useMemo(() => {
    if (shown.length === 0) {
      return NONE
    }
    const listed = new Set(listedHostKey ? listedHostKey.split('\n') : [])
    const remaining = shown.filter((server) => {
      const via = parseExecutionHostId(server.viaHostId)
      if (via?.kind !== 'runtime') {
        return true
      }
      const relayedHostId = toRuntimeExecutionHostId(
        toRelayedWslHostEnvironmentId({
          pairedEnvironmentId: via.environmentId,
          hostEnvironmentId: server.environmentId
        })
      )
      return !listed.has(relayedHostId)
    })
    return remaining.length === shown.length ? shown : remaining
  }, [shown, listedHostKey])
}
