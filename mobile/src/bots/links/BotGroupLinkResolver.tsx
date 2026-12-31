import { useEffect, useEffectEvent } from 'react'
import { Alert } from 'react-native'
import { useRouter } from 'expo-router'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { NewWorkspaceLoadingDrawer } from '../../new-workspace/NewWorkspaceLoadingDrawer'
import { groupList } from '../bot-group-operations'
import { botGroupRouteHref } from '../bot-group-room-host'
import { botLinkUnreachableLine } from './bot-link-copy'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import type { BotGroupLinkTarget } from './bot-link-target'
import { isPendingBotLink, type PendingBotLink } from './pending-bot-link'
import type { BotLinkHostAnswers } from './use-bot-link-host-answers'
import { botPlaceClient } from '../chats/use-open-bot-home'

const LIST_TIMEOUT_MS = 10_000

/** Opens a link to a room's post on the paired computer, or server it relays, that has the group. */
export function BotGroupLinkResolver({
  link,
  target,
  gate,
  onDone
}: {
  link: PendingBotLink
  target: BotGroupLinkTarget
  gate: BotLinkHostAnswers
  onDone: () => void
}) {
  const { answers, computers, clientFor, hosts } = gate
  const router = useRouter()
  const t = useMobileTranslation()
  const { groupId, threadId, postId } = target
  const holds = useEffectEvent(async (computer: BotLinkComputerAnswer) => {
    const client = clientFor(computer.pairedHostId)
    if (!client) {
      return false
    }
    const reply = await groupList.request(botPlaceClient(client, computer), undefined, {
      timeoutMs: LIST_TIMEOUT_MS
    })
    return groupList.interpret(reply).groups.some((group) => group.id === groupId)
  })
  const settle = useEffectEvent(
    (found: BotLinkComputerAnswer | undefined, silent: BotLinkComputerAnswer[]) => {
      if (!isPendingBotLink(link)) {
        return
      }
      if (found) {
        router.push(
          botGroupRouteHref(found.pairedHostId, groupId, found.executionHost, threadId, postId)
        )
      } else {
        Alert.alert(
          t('bots.link.openFailed', 'Couldn’t open this link'),
          hosts.length === 0
            ? t(
                'bots.link.pairRequired',
                'To open this link, pair this phone with a computer, then open the link again.'
              )
            : silent.length > 0
              ? botLinkUnreachableLine(
                  t,
                  silent.flatMap(
                    ({ serverLabel, pairedHostId }) =>
                      serverLabel ?? hosts.find((host) => host.id === pairedHostId)?.name ?? []
                  ),
                  getUiIntlLocale()
                )
              : t(
                  'bots.groups.post.roomNotPaired',
                  'That group chat isn’t on a computer paired with this phone.'
                )
        )
      }
      onDone()
    }
  )
  useEffect(() => {
    if (answers === null) {
      return
    }
    let live = true
    const listed = [...computers.values()]
    void Promise.all(
      listed.map(async (computer) => ({
        computer,
        read:
          computer.answer.kind === 'unreachable'
            ? ('silent' as const)
            : await holds(computer).catch(() => 'silent' as const)
      }))
    ).then((reads) => {
      if (live) {
        settle(
          reads.find(({ read }) => read === true)?.computer,
          reads.flatMap(({ computer, read }) => (read === 'silent' ? [computer] : []))
        )
      }
    })
    return () => {
      live = false
    }
  }, [answers, computers])
  return <NewWorkspaceLoadingDrawer visible download={null} onCancel={onDone} />
}
