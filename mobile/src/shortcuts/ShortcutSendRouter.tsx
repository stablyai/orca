import { useCallback, useEffect, useRef } from 'react'
import { Alert } from 'react-native'
import { parseExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { hostBotsKey } from '../bots/host-bots-read'
import { readAllListedHostBots, subscribeHostBots } from '../bots/host-bot-store'
import { useOpenBotHome } from '../bots/use-open-bot-home'
import { loadHosts } from '../host-catalog/host-store'
import { translate } from '../i18n/mobile-i18n'
import { useRpcClientContext } from '../transport/connection/client-context'
import {
  finishShortcutSend,
  isShortcutSendOpened,
  markShortcutSendOpened,
  refreshShortcutSends,
  unmarkShortcutSendOpened,
  useShortcutSends,
  type ShortcutSend
} from './pending-shortcut-sends'
import { startShortcutBotSnapshot } from './shortcut-bot-snapshot'

// Long enough for Home to read a just-connected computer's bots; past it, the send uses the saved bot.
const LISTING_WAIT_MS = 10_000
// Its Home Chat normally takes it within a second or two; past this it is offline or not ready.
const CLAIM_WAIT_MS = 20_000

type Listing = 'listed' | 'missing' | 'unknown'

/** Whether the bot's computer still lists it, waiting a little for a computer not yet read. */
function waitForListing(send: ShortcutSend, signal: AbortSignal): Promise<Listing> {
  const key = hostBotsKey(send.bot.pairedHostId, send.bot.executionHostId)
  const read = (): Listing | null => {
    const bots = readAllListedHostBots().get(key)
    if (!bots) {
      return null
    }
    return bots.some((bot) => bot.id === send.bot.botId) ? 'listed' : 'missing'
  }
  return new Promise((resolve) => {
    const now = read()
    if (now) {
      resolve(now)
      return
    }
    const done = (listing: Listing) => {
      unsubscribe()
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve(listing)
    }
    const abort = () => done('unknown')
    const unsubscribe = subscribeHostBots(() => {
      const next = read()
      if (next) {
        done(next)
      }
    })
    const timer = setTimeout(() => done('unknown'), LISTING_WAIT_MS)
    signal.addEventListener('abort', abort)
  })
}

/** Takes sends Shortcuts queued, one at a time: checks the bot is still there, then opens its Home,
 *  whose session puts the message in Home Chat. Also keeps the bot list Shortcuts reads current. */
export function ShortcutSendRouter() {
  const sends = useShortcutSends()
  const openBotHome = useOpenBotHome()
  // Told once per send that it is waiting, however many times it is retried.
  const toldWaiting = useRef(new Set<string>())
  const { getKnownState } = useRpcClientContext()
  // Per send, not per head: opening one send moves the head on to the next.
  const claimWaits = useRef(new Map<string, () => void>())

  // Still unclaimed: the chat never loaded. It stays queued and is tried again once the computer's
  // bots are read, or on the next launch.
  const waitForClaim = useCallback(
    (send: ShortcutSend) => {
      claimWaits.current.get(send.id)?.()
      let stopRetry: (() => void) | null = null
      const timer = setTimeout(() => {
        if (!isShortcutSendOpened(send.id)) {
          return
        }
        if (!toldWaiting.current.has(send.id)) {
          toldWaiting.current.add(send.id)
          const vars = { computer: send.bot.computerName, bot: send.bot.name }
          Alert.alert(
            translate('shortcuts.send.waitingTitle', 'Message waiting'),
            // Connected but unclaimed: the bot's Home Chat hasn't started, e.g. its agent failed to start.
            getKnownState(send.bot.pairedHostId) === 'connected'
              ? translate(
                  'shortcuts.send.botNotReady',
                  '{{bot}} isn’t ready yet. Your message will be sent when its Home chat starts.',
                  vars
                )
              : translate(
                  'shortcuts.send.waiting',
                  'Orca can’t reach {{computer}} right now. Your message to {{bot}} will be sent when it connects.',
                  vars
                )
          )
        }
        const key = hostBotsKey(send.bot.pairedHostId, send.bot.executionHostId)
        const listedBefore = readAllListedHostBots().get(key)
        stopRetry = subscribeHostBots(() => {
          const listed = readAllListedHostBots().get(key)
          if (listed && listed !== listedBefore) {
            stop()
            unmarkShortcutSendOpened(send.id)
          }
        })
      }, CLAIM_WAIT_MS)
      const stop = () => {
        clearTimeout(timer)
        stopRetry?.()
        claimWaits.current.delete(send.id)
      }
      claimWaits.current.set(send.id, stop)
    },
    [getKnownState]
  )

  useEffect(() => {
    const waits = claimWaits.current
    return () => waits.forEach((stop) => stop())
  }, [])

  useEffect(() => {
    if (!OrcaShortcuts) {
      return
    }
    const stopSnapshot = startShortcutBotSnapshot()
    refreshShortcutSends()
    const subscription = OrcaShortcuts.addListener('onSendQueued', refreshShortcutSends)
    return () => {
      stopSnapshot()
      subscription.remove()
    }
  }, [])

  const head = sends.find((send) => !isShortcutSendOpened(send.id)) ?? null
  useEffect(() => {
    if (!head) {
      return
    }
    const attempt = new AbortController()
    void (async () => {
      const hosts = await loadHosts()
      if (attempt.signal.aborted) {
        return
      }
      if (!hosts.some((host) => host.id === head.bot.pairedHostId)) {
        finishShortcutSend(head.id)
        Alert.alert(
          translate('shortcuts.send.notSent', 'Message not sent'),
          translate(
            'shortcuts.send.computerUnpaired',
            'Orca is no longer paired with {{computer}}, so your message to {{bot}} wasn’t sent.',
            { computer: head.bot.computerName, bot: head.bot.name }
          )
        )
        return
      }
      const listing = await waitForListing(head, attempt.signal)
      if (attempt.signal.aborted) {
        return
      }
      if (listing === 'missing') {
        finishShortcutSend(head.id)
        Alert.alert(
          translate('shortcuts.send.notSent', 'Message not sent'),
          translate(
            'shortcuts.send.botGone',
            '{{bot}} is no longer on {{computer}}, so your message wasn’t sent.',
            { computer: head.bot.computerName, bot: head.bot.name }
          )
        )
        return
      }
      const executionHost = parseExecutionHostId(head.bot.executionHostId)?.id
      if (!executionHost) {
        finishShortcutSend(head.id)
        return
      }
      markShortcutSendOpened(head.id)
      openBotHome(
        { pairedHostId: head.bot.pairedHostId, executionHost },
        { id: head.bot.botId, name: head.bot.name, folderWorkspaceId: head.bot.folderWorkspaceId }
      )
      waitForClaim(head)
    })()
    return () => attempt.abort()
  }, [head, openBotHome, waitForClaim])

  return null
}
