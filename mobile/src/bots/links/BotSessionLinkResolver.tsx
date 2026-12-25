import { useEffect, useEffectEvent, useRef } from 'react'
import { Alert } from 'react-native'
import { useRouter } from 'expo-router'
import { NewWorkspaceLoadingDrawer } from '../../new-workspace/NewWorkspaceLoadingDrawer'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { BOT_LINK_HOST_WAIT_MS, type BotLinkHostAnswers } from './use-bot-link-host-answers'
import type { BotSessionLinkTarget } from './bot-link-target'
import {
  abortWhenNotPending,
  botLinkPublishGeneration,
  type PendingBotLink
} from './pending-bot-link'
import { withoutRelayedTwins, type BotLinkComputerAnswer } from './bot-link-host-reads'
import { readWhileBotLinkConnected } from './bot-link-connection-read'
import { locateBotSessionLink } from './bot-session-link-locate'
import { botHomeWorktreeId, ensureBotHomeChat } from '../core/host-bots-read'
import {
  botLinkAmbiguousLine,
  botLinkMissingLine,
  botLinkOfflineLine,
  botLinkOpenFailureLine,
  botLinkRoomOpenFailureLine
} from './bot-link-copy'
import {
  botLinkComputerName,
  botLinkDisplayName,
  botLinkUnreachableNoticeLine,
  botLinkUpdateNoticeTitle,
  botLinkUpdateHostId,
  botLinkUpdatePress
} from './bot-link-notice'
import { botGroupRouteTarget } from '../bot-group-room-host'
import { openBotSessionLink } from './bot-session-link-open'
import type { MobileSessionRouteParams } from '../../session/mobile-session-route'
import type { HostStackRouteTarget } from '../../navigation/host-stack-navigation'
import { waitForRpcClientReconnected } from '../../transport/rpc/rpc-client-reconnect-wait'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { resolveBotLink } from '../../../../src/shared/bots/bot-link-resolution'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'

export function BotSessionLinkResolver({
  link,
  target,
  gate,
  onOpenSession,
  onOpenRoom,
  onDone,
  onFallBack
}: {
  /** The pending entry this resolver serves; its work stops once that entry is no longer pending. */
  link: PendingBotLink
  target: BotSessionLinkTarget
  gate: BotLinkHostAnswers
  /** The router's opens: this resolver unmounting would cancel one of its own still waiting. */
  onOpenSession: (params: MobileSessionRouteParams) => void
  /** The router's open, so a room still waiting on its computer's screen outlives this resolver. */
  onOpenRoom: (hostId: string, target: HostStackRouteTarget) => void
  onDone: () => void
  /** A thread link (no session) that several or no computers answer goes on as the plain bot link. */
  onFallBack: () => void
}) {
  const { hosts, answers, computers, clientFor, failed } = gate
  const router = useRouter()
  const t = useMobileTranslation()
  const activeAttempt = useRef<AbortController | null>(null)
  const readClients = useEffectEvent(clientFor)
  const done = useEffectEvent(onDone)
  const fallBack = useEffectEvent(onFallBack)
  const open = useEffectEvent(onOpenSession)
  const openRoom = useEffectEvent(onOpenRoom)
  const pairedNameOf = useEffectEvent((pairedHostId: string) =>
    botLinkDisplayName(hosts.find((host) => host.id === pairedHostId)?.name)
  )
  const nameOf = useEffectEvent((computer: BotLinkComputerAnswer) =>
    botLinkComputerName(computer, hosts.find((host) => host.id === computer.pairedHostId)?.name)
  )
  const unavailable = useEffectEvent((message: string) => {
    Alert.alert(t('bots.link.openFailed', 'Couldn’t open this link'), message)
  })
  const updateNeeded = useEffectEvent(
    (names: readonly (string | undefined)[], pairedHostId?: string) => {
      Alert.alert(
        botLinkUpdateNoticeTitle(t, names, getUiIntlLocale()),
        t('bots.link.needsNewerOrca', 'Opening this link needs a newer version.'),
        pairedHostId
          ? [
              { text: t('common.cancel', 'Cancel'), style: 'cancel' },
              {
                text: t('host.updateNotice.update', 'Update'),
                onPress: botLinkUpdatePress(pairedHostId, (href) => router.push(href))
              }
            ]
          : undefined
      )
    }
  )
  useEffect(() => {
    if (answers === null) {
      return
    }
    let live = true
    const attempt = new AbortController()
    activeAttempt.current = attempt
    const stopWatching = abortWhenNotPending(link, attempt)
    void (async () => {
      let openingOn: BotLinkComputerAnswer | undefined
      let handedOff = false
      try {
        if (attempt.signal.aborted) {
          return
        }
        if (failed) {
          unavailable(botLinkOpenFailureLine(t, undefined))
          return
        }
        if (hosts.length === 0) {
          // Pair stays valid after this link is cleared, until a newer link is published.
          const generation = botLinkPublishGeneration()
          Alert.alert(
            t('bots.link.pairTitle', 'Pair a computer'),
            t(
              'bots.link.pairRequired',
              'To open this link, pair this phone with a computer, then open the link again.'
            ),
            [
              { text: t('common.cancel', 'Cancel'), style: 'cancel' },
              {
                text: t('bots.link.pairAction', 'Pair a computer'),
                onPress: () => {
                  if (botLinkPublishGeneration() === generation) {
                    router.push('/pair')
                  }
                }
              }
            ]
          )
          return
        }
        const asked = [...computers.values()].filter(
          (computer) => !target.hostKey || computer.key === target.hostKey
        )
        if (target.hostKey) {
          // The shared wait ended before the pick, so a picked computer mid-reconnect gets its own.
          await Promise.all(
            asked
              .map((computer) => readClients(computer.pairedHostId))
              .filter((client): client is RpcClient => client !== null)
              .map((client) =>
                waitForRpcClientReconnected(client, BOT_LINK_HOST_WAIT_MS, attempt.signal)
              )
          )
          if (!live || attempt.signal.aborted) {
            return
          }
        }
        const found = await locateBotSessionLink(target, asked, readClients, attempt.signal)
        if (!live || attempt.signal.aborted) {
          return
        }
        const thread = !target.sessionId && !(found.kind === 'failed' && found.unverified)
        if (thread && !target.hostKey && (found.kind === 'missing' || found.kind === 'ambiguous')) {
          handedOff = true
          fallBack()
          return
        }
        // A thread link lands on its bot's Home where that computer can't open the chat.
        const home =
          found.kind === 'home' ||
          (thread && (found.kind === 'update-needed' || found.kind === 'failed'))
            ? found.home
            : undefined
        if (home) {
          openingOn = home.computer
          if (!home.current()) {
            unavailable(
              readClients(home.computer.pairedHostId)?.getState() !== 'connected'
                ? botLinkOfflineLine(t, nameOf(home.computer))
                : botLinkOpenFailureLine(t, nameOf(home.computer))
            )
            return
          }
          const opened = await readWhileBotLinkConnected(
            home.client,
            (signal) =>
              ensureBotHomeChat(home.client, home.bot.id, {
                signal,
                timeoutMs: 5000,
                budgetSpansConnect: true,
                failWhenDisconnected: true,
                beforeSend: () => {
                  if (!live || !home.current()) {
                    throw new Error('Opening superseded')
                  }
                }
              }),
            { signal: attempt.signal }
          )
          if (live && !attempt.signal.aborted && home.current()) {
            if (opened.unverified) {
              return unavailable(botLinkOpenFailureLine(t, nameOf(home.computer)))
            }
            open({
              hostId: home.computer.pairedHostId,
              executionHost: home.computer.executionHost,
              expectedPeerFingerprint: home.computer.peer,
              worktreeId: botHomeWorktreeId(home.bot),
              name: home.bot.name,
              ...(opened.sessionId ? { paneKey: chatPaneKey(opened.sessionId) } : {})
            })
          }
        } else if (found.kind === 'update-needed') {
          const { computer } = found.home
          const servingHost = found.servingHost === true
          // The serving computer, or the bot's own: only the paired computer itself offers Update.
          updateNeeded(
            [servingHost ? pairedNameOf(computer.pairedHostId) : nameOf(computer)],
            botLinkUpdateHostId(computer, servingHost)
          )
        } else if (found.kind === 'failed') {
          unavailable(botLinkOpenFailureLine(t, nameOf(found.home.computer)))
        } else if (found.kind === 'open') {
          openingOn = found.session.computer
          const { session, opened } = await openBotSessionLink(
            found.session,
            target,
            asked,
            readClients,
            attempt.signal
          )
          const { computer, sessionId, itemId, current } = session
          if (!live || attempt.signal.aborted) {
            return
          }
          if (opened.kind === 'opened' && current()) {
            open({
              hostId: computer.pairedHostId,
              executionHost: computer.executionHost,
              expectedPeerFingerprint: computer.peer,
              worktreeId: opened.target.worktreeId,
              paneKey: chatPaneKey(sessionId),
              ...(itemId ? { botItem: JSON.stringify({ sessionId, itemId }) } : {})
            })
          } else if (opened.kind === 'room' && current()) {
            // Over the computer's screen, as a chat opens, so Back leads there.
            const { pairedHostId: hostId, executionHost, peer } = computer
            const room = botGroupRouteTarget(hostId, opened.groupId, executionHost, opened.threadId)
            openRoom(
              hostId,
              peer && room.params.executionHost
                ? { ...room, params: { ...room.params, expectedPeerFingerprint: peer } }
                : room
            )
          } else if (
            opened.kind === 'failed' &&
            'room' in opened &&
            opened.failure.reason === 'unsupported' &&
            (opened.failure.code === 'method_not_found' ||
              opened.failure.code === 'runtime_compat_block') &&
            readClients(computer.pairedHostId)?.getState() === 'connected'
          ) {
            // Too old to list its groups: the same update notice as a link this computer can't open.
            // A refusal such as forbidden or invalid_argument is not an older computer: the usual line.
            updateNeeded([nameOf(computer)], botLinkUpdateHostId(computer, false))
          } else {
            unavailable(
              readClients(computer.pairedHostId)?.getState() !== 'connected'
                ? botLinkOfflineLine(t, nameOf(computer))
                : opened.kind === 'failed' && 'room' in opened
                  ? botLinkRoomOpenFailureLine(t, nameOf(computer), opened.failure)
                  : botLinkOpenFailureLine(
                      t,
                      nameOf(computer),
                      opened.kind === 'failed' ? opened.failure : undefined
                    )
            )
          }
        } else {
          const listed = withoutRelayedTwins(asked, target.botId)
          const unreadable = listed.find((computer) => computer.answer.kind === 'unreadable')
          if (unreadable) {
            unavailable(botLinkOpenFailureLine(t, nameOf(unreadable)))
            return
          }
          const unresolved = resolveBotLink(
            target.botId,
            listed.map((computer) => ({
              hostId: computer.key,
              answer:
                readClients(computer.pairedHostId)?.getState() !== 'connected'
                  ? { kind: 'unreachable' as const }
                  : computer.answer
            }))
          )
          if (unresolved.kind === 'pick') {
            const names = unresolved.matches.flatMap(({ hostId }) => {
              const computer = computers.get(hostId)
              return (computer && nameOf(computer)) ?? []
            })
            unavailable(
              botLinkAmbiguousLine(
                t,
                names.length === unresolved.matches.length ? names : [],
                getUiIntlLocale()
              )
            )
          } else if (unresolved.kind === 'update-needed' || unresolved.kind === 'unreachable') {
            // Every matching host counts toward the notice, named or not.
            const names = unresolved.hostIds.map((id) => {
              const computer = computers.get(id)
              return computer && nameOf(computer)
            })
            const only =
              unresolved.hostIds.length === 1 ? computers.get(unresolved.hostIds[0]) : undefined
            if (unresolved.kind === 'update-needed') {
              updateNeeded(names, only && botLinkUpdateHostId(only, false))
            } else {
              unavailable(
                only && readClients(only.pairedHostId)?.getState() !== 'connected'
                  ? botLinkOfflineLine(t, names[0])
                  : botLinkUnreachableNoticeLine(t, names, getUiIntlLocale())
              )
            }
          } else {
            const known =
              unresolved.kind === 'open' ? computers.get(unresolved.match.hostId) : undefined
            unavailable(known ? botLinkOpenFailureLine(t, nameOf(known)) : botLinkMissingLine(t))
          }
        }
      } catch {
        if (live && !attempt.signal.aborted) {
          const name = openingOn && nameOf(openingOn)
          unavailable(
            openingOn && readClients(openingOn.pairedHostId)?.getState() !== 'connected'
              ? botLinkOfflineLine(t, name)
              : botLinkOpenFailureLine(t, name)
          )
        }
      } finally {
        if (live && !attempt.signal.aborted && !handedOff) {
          done()
        }
      }
    })()
    return () => {
      live = false
      stopWatching()
      attempt.abort()
    }
  }, [answers, computers, failed, hosts, link, router, t, target])
  return (
    <NewWorkspaceLoadingDrawer
      visible
      download={null}
      onCancel={() => {
        activeAttempt.current?.abort()
        onDone()
      }}
    />
  )
}
