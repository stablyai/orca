import { useCallback, useEffect, useRef } from 'react'
import { Alert } from 'react-native'
import { AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS } from '../../../src/shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { parseExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { hostBotsKey } from '../bots/host-bots-read'
import { readAllListedHostBots, subscribeHostBots } from '../bots/host-bot-store'
import { botPlaceClient, useOpenBotHome } from '../bots/use-open-bot-home'
import { loadHosts } from '../host-catalog/host-store'
import { translate } from '../i18n/mobile-i18n'
import { useRpcClientContext } from '../transport/connection/client-context'
import { deliverShortcutSend } from './deliver-shortcut-send'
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
// A bot that can't start may republish its computer's list on every try.
const RETRY_DELAY_MS = 5_000

type Listing = 'listed' | 'missing' | 'unknown'

function listedBotsOf(send: ShortcutSend) {
  return readAllListedHostBots().get(hostBotsKey(send.bot.pairedHostId, send.bot.executionHostId))
}

/** Whether the bot's computer still lists it, waiting a little for a computer not yet read. */
function waitForListing(send: ShortcutSend, signal: AbortSignal): Promise<Listing> {
  const read = (): Listing | null => {
    const bots = listedBotsOf(send)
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

/** Takes sends Shortcuts queued, one at a time: checks the bot is still there, opens its Home and
 *  sends the message to its Home Chat. Also keeps the bot list Shortcuts reads current. */
export function ShortcutSendRouter() {
  const sends = useShortcutSends()
  const openBotHome = useOpenBotHome()
  // Told once per send that it is waiting, however many times it is retried.
  const toldWaiting = useRef(new Set<string>())
  const { getAllClients, getKnownState } = useRpcClientContext()
  // Opened once per send, so a retry doesn't take the user off another screen.
  const homeOpened = useRef(new Set<string>())
  // Per send, not per head: opening one send moves the head on to the next.
  const retryStops = useRef(new Map<string, () => void>())

  // It stays queued and is tried again once the computer's bots are read, or on the next launch.
  const keepWaiting = useCallback(
    (send: ShortcutSend, listedBefore: ReturnType<typeof listedBotsOf>) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const retry = () => {
        stop()
        unmarkShortcutSendOpened(send.id)
      }
      const unsubscribe = subscribeHostBots(() => {
        const listed = listedBotsOf(send)
        if (timer === null && listed && listed !== listedBefore) {
          timer = setTimeout(retry, RETRY_DELAY_MS)
        }
      })
      const stop = () => {
        unsubscribe()
        if (timer !== null) {
          clearTimeout(timer)
        }
        retryStops.current.delete(send.id)
      }
      retryStops.current.get(send.id)?.()
      retryStops.current.set(send.id, stop)
      if (toldWaiting.current.has(send.id)) {
        return
      }
      toldWaiting.current.add(send.id)
      const vars = { computer: send.bot.computerName, bot: send.bot.name }
      Alert.alert(
        translate('shortcuts.send.waitingTitle', 'Message waiting'),
        // Connected but not taken: the bot's Home Chat hasn't started, e.g. its agent failed to start.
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
    },
    [getKnownState]
  )

  useEffect(() => {
    const stops = retryStops.current
    return () => stops.forEach((stop) => stop())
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
      // The computer refuses a message id this old, since it can no longer tell whether it ran.
      if (Date.now() - head.createdAt > AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS) {
        finishShortcutSend(head.id)
        Alert.alert(
          translate('shortcuts.send.notSent', 'Message not sent'),
          translate(
            'shortcuts.send.tooOld',
            'Your message to {{bot}} waited more than a day, so it wasn’t sent.',
            { bot: head.bot.name }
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
      const place = { pairedHostId: head.bot.pairedHostId, executionHost }
      const listedBefore = listedBotsOf(head)
      markShortcutSendOpened(head.id)
      if (!homeOpened.current.has(head.id)) {
        homeOpened.current.add(head.id)
        openBotHome(place, {
          id: head.bot.botId,
          name: head.bot.name,
          folderWorkspaceId: head.bot.folderWorkspaceId
        })
      }
      const client = getAllClients().find((entry) => entry.hostId === place.pairedHostId)?.client
      if (client && (await deliverShortcutSend(botPlaceClient(client, place), head))) {
        finishShortcutSend(head.id)
        return
      }
      keepWaiting(head, listedBefore)
    })()
    return () => attempt.abort()
  }, [getAllClients, head, keepWaiting, openBotHome])

  return null
}
