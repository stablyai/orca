import { useGlobalSearchParams, usePathname } from 'expo-router'
import { useCallback, useEffect, useRef } from 'react'
import { Alert, AppState } from 'react-native'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { botPlaceClient, useOpenBotHome } from '../bots/use-open-bot-home'
import { hostWasRemovedSince } from '../host-catalog/host-list-mutation-queue'
import { translate } from '../i18n/mobile-i18n'
import { readWorkspaceRouteExecutionHost } from '../navigation/route-param-reader'
import { workspaceOnScreen } from '../notifications/delivery-policy/notification-viewing-policy'
import { useRpcClientContext } from '../transport/connection/client-context'
import { botPlaceOf, type ShortcutSendOutcome } from './attempt-shortcut-send'
import { refreshShortcutSends, type ShortcutSend } from './pending-shortcut-sends'
import { startShortcutBotSnapshot } from './shortcut-bot-snapshot'
import { createShortcutHomeOpens } from './shortcut-home-opens'
import { startShortcutSendRunner } from './shortcut-send-runner'

function notSentLine(send: ShortcutSend, outcome: ShortcutSendOutcome): string | null {
  const vars = { computer: send.bot.computerName, bot: send.bot.name }
  switch (outcome.kind) {
    case 'refused':
      return outcome.reason
    case 'unpaired':
      return translate(
        'shortcuts.send.computerUnpaired',
        'Orca is no longer paired with {{computer}}, so your message to {{bot}} wasn’t sent.',
        vars
      )
    case 'too-old':
      return translate(
        'shortcuts.send.tooOld',
        'Your message to {{bot}} waited more than a day, so it wasn’t sent.',
        vars
      )
    case 'bot-gone':
      return translate(
        'shortcuts.send.botGone',
        '{{bot}} is no longer on {{computer}}, so your message wasn’t sent.',
        vars
      )
    case 'withdrawn':
      return translate(
        'shortcuts.send.withdrawn',
        'Your message to {{bot}} was taken back before the bot got it, so it wasn’t sent.',
        vars
      )
    case 'rejected':
      return translate(
        'shortcuts.send.rejected',
        '{{bot}} couldn’t take your message, so it wasn’t sent. Its chat shows why.',
        vars
      )
    case 'delivered':
    case 'waiting':
    case 'in-earlier-chat':
    case 'maybe-sent':
      return null
  }
}

function tellFinished(send: ShortcutSend, outcome: ShortcutSendOutcome): void {
  if (outcome.kind === 'maybe-sent') {
    Alert.alert(
      translate('shortcuts.send.maybeSentTitle', 'Message may have been sent'),
      translate(
        'shortcuts.send.maybeSent',
        'Orca didn’t hear back from {{computer}} about your message to {{bot}}. Check the chat before you send it again.',
        { computer: send.bot.computerName, bot: send.bot.name }
      )
    )
    return
  }
  if (outcome.kind === 'in-earlier-chat') {
    Alert.alert(
      translate('shortcuts.send.earlierChatTitle', 'Check the earlier chat'),
      translate(
        'shortcuts.send.earlierChat',
        '{{computer}} got your message, but {{bot}} has a new Home chat since, so Orca can’t tell if the bot took it. Look in the earlier chat before you send it again.',
        { computer: send.bot.computerName, bot: send.bot.name }
      )
    )
    return
  }
  const line = notSentLine(send, outcome)
  if (line) {
    Alert.alert(translate('shortcuts.send.notSent', 'Message not sent'), line)
  }
}

function tellWaiting(send: ShortcutSend, connected: boolean, reason: string | undefined): void {
  const vars = { computer: send.bot.computerName, bot: send.bot.name }
  if (send.triedSessionId) {
    Alert.alert(
      translate('shortcuts.send.noAnswerTitle', 'No answer yet'),
      translate(
        'shortcuts.send.noAnswer',
        'Orca hasn’t heard back from {{computer}} about your message to {{bot}}. It will check again. Look in the chat before you send it again.',
        vars
      )
    )
    return
  }
  const line = connected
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
  Alert.alert(
    translate('shortcuts.send.waitingTitle', 'Message waiting'),
    connected && reason ? `${line}\n\n${reason}` : line
  )
}

/** Sends what Shortcuts queued, and keeps the bot list Shortcuts reads current. */
export function ShortcutSendRouter() {
  const openBotHome = useOpenBotHome()
  const clients = useRpcClientContext()
  const pathname = usePathname()
  const { hostId, worktreeId, executionHost, open } = useGlobalSearchParams<{
    hostId?: string
    worktreeId?: string
    executionHost?: string
    open?: string
  }>()
  const onScreen = useCallback(
    () =>
      workspaceOnScreen(pathname, {
        hostId,
        worktreeId,
        executionHost: readWorkspaceRouteExecutionHost(executionHost),
        open
      }),
    [pathname, hostId, worktreeId, executionHost, open]
  )
  // The newest of each, so the sends under way don't restart when one changes.
  const app = useRef({ openBotHome, clients, onScreen })
  const homesRef = useRef<ReturnType<typeof createShortcutHomeOpens> | null>(null)
  useEffect(() => {
    app.current = { openBotHome, clients, onScreen }
    homesRef.current?.screenChanged()
  }, [openBotHome, clients, onScreen])

  useEffect(() => {
    if (!OrcaShortcuts) {
      return
    }
    // Once per send each launch, so a retry doesn't repeat the alert.
    const told = new Set<string>()
    const toldKey = (send: ShortcutSend) => `${send.id} ${send.triedSessionId ? 'tried' : ''}`
    const homes = createShortcutHomeOpens({
      open: (send, current, opened) => {
        const place = botPlaceOf(send)
        if (place) {
          const { botId: id, name, folderWorkspaceId } = send.bot
          const stillPaired = () => !hostWasRemovedSince(place.pairedHostId, send.createdAt)
          app.current.openBotHome(
            place,
            { id, name, folderWorkspaceId },
            {
              current: () => current() && stillPaired(),
              beforeSend: () => {
                if (!stillPaired()) {
                  throw new Error('Computer was removed')
                }
              },
              opened
            }
          )
        }
      },
      onScreen: () => app.current.onScreen()
    })
    homesRef.current = homes
    const isConnected = (hostId: string) =>
      app.current.clients.getKnownState(hostId) === 'connected'
    const stopRunner = startShortcutSendRunner({
      openHome: homes.open,
      client: (place) => {
        const paired = app.current.clients
          .getAllClients()
          .find(({ hostId }) => hostId === place.pairedHostId)
        return paired && botPlaceClient(paired.client, place)
      },
      isConnected,
      subscribeHost: (hostId, listener) => app.current.clients.subscribeHostState(hostId, listener),
      waiting: (sends, reason) => {
        const untold = sends.filter((send) => !told.has(toldKey(send)))
        const latest = untold.find((send) => send.triedSessionId) ?? untold.at(-1)
        if (latest) {
          sends.forEach((send) => told.add(toldKey(send)))
          homes.open(latest)
          tellWaiting(latest, isConnected(latest.bot.pairedHostId), reason)
        }
      },
      finished: (send, outcome) => {
        homes.finished(send, outcome.kind)
        tellFinished(send, outcome)
      }
    })
    const stopSnapshot = startShortcutBotSnapshot(app.current.clients)
    const queued = OrcaShortcuts.addListener('onSendQueued', refreshShortcutSends)
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshShortcutSends()
      }
    })
    refreshShortcutSends()
    return () => {
      homesRef.current = null
      stopSnapshot()
      stopRunner()
      queued.remove()
      foreground.remove()
    }
  }, [])

  return null
}
