import { useEffect, useRef } from 'react'
import { Alert, AppState } from 'react-native'
import { parseExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { subscribeHostBots } from '../bots/host-bot-store'
import { useOpenBotHome } from '../bots/use-open-bot-home'
import { translate } from '../i18n/mobile-i18n'
import { useRpcClientContext } from '../transport/connection/client-context'
import { attemptShortcutSend, listedBotsOf } from './attempt-shortcut-send'
import {
  finishShortcutSend,
  pendingShortcutSends,
  refreshShortcutSends,
  subscribeShortcutSends,
  type ShortcutSend
} from './pending-shortcut-sends'
import { startShortcutBotSnapshot } from './shortcut-bot-snapshot'
import { startShortcutSendRunner, type ShortcutSendOutcome } from './shortcut-send-runner'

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
    case 'place-unknown':
      return translate(
        'shortcuts.send.placeUnknown',
        'Orca can’t tell which computer {{bot}} is on, so your message wasn’t sent.',
        vars
      )
    case 'delivered':
    case 'waiting':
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
        'Orca lost its connection to {{computer}} while sending your message to {{bot}}. Check the chat before you send it again.',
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

/** Sends what Shortcuts queued to each bot's Home Chat, opening its Home, and keeps the bot list
 *  Shortcuts reads current. */
export function ShortcutSendRouter() {
  const openBotHome = useOpenBotHome()
  const clients = useRpcClientContext()
  // The newest of each, so the sends under way don't restart when one changes.
  const app = useRef({ openBotHome, clients })
  useEffect(() => {
    app.current = { openBotHome, clients }
  }, [openBotHome, clients])

  useEffect(() => {
    if (!OrcaShortcuts) {
      return
    }
    // Once per send, so a retry neither repeats the alert nor takes the user off another screen.
    const told = new Set<string>()
    const homeOpened = new Set<string>()
    let newest: ShortcutSend | null = null
    const openHome = (send: ShortcutSend) => {
      const executionHost = parseExecutionHostId(send.bot.executionHostId)?.id
      if (!executionHost || homeOpened.has(send.id)) {
        return
      }
      homeOpened.add(send.id)
      // With sends to two bots, the later one's Home stays on screen.
      if (newest && newest.createdAt > send.createdAt) {
        return
      }
      newest = send
      app.current.openBotHome(
        { pairedHostId: send.bot.pairedHostId, executionHost },
        {
          id: send.bot.botId,
          name: send.bot.name,
          folderWorkspaceId: send.bot.folderWorkspaceId
        },
        { current: () => newest === send }
      )
    }
    const isConnected = (send: ShortcutSend) =>
      app.current.clients.getKnownState(send.bot.pairedHostId) === 'connected'
    const runner = startShortcutSendRunner({
      pending: pendingShortcutSends,
      attempt: (send, signal) =>
        attemptShortcutSend(send, signal, {
          openHome: () => openHome(send),
          client: (hostId) =>
            app.current.clients.getAllClients().find((entry) => entry.hostId === hostId)?.client
        }),
      readiness: (send) => ({ listing: listedBotsOf(send), connected: isConnected(send) }),
      subscribeReadiness: (send, listener) => {
        const stops = [
          subscribeHostBots(listener),
          app.current.clients.subscribeHostState(send.bot.pairedHostId, listener)
        ]
        return () => stops.forEach((stop) => stop())
      },
      waiting: (sends, reason) => {
        const latest = sends.findLast((send) => !told.has(send.id))
        if (latest) {
          sends.forEach((send) => told.add(send.id))
          openHome(latest)
          tellWaiting(latest, isConnected(latest), reason)
        }
      },
      finish: (send, outcome) => {
        finishShortcutSend(send.id)
        tellFinished(send, outcome)
      }
    })
    const snapshot = startShortcutBotSnapshot()
    const stops = [
      subscribeShortcutSends(runner.update),
      // An unpaired computer's client closes; nothing else says its bots should leave the list.
      app.current.clients.subscribeAllHosts(snapshot.schedule),
      snapshot.stop,
      runner.stop
    ]
    const queued = OrcaShortcuts.addListener('onSendQueued', refreshShortcutSends)
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshShortcutSends()
      }
    })
    refreshShortcutSends()
    return () => {
      stops.forEach((stop) => stop())
      queued.remove()
      foreground.remove()
    }
  }, [])

  return null
}
