import { BOT_MENTION_NODE } from '#shared/native-chat/input/composer/dom/bot-mention'
import { botMentionsAt } from '#shared/bots/turns/bot-mention-context'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import type { NoProjectChoice } from './use-no-project-choice'
import type { useStartPageContacts } from './use-start-page-contacts'
import { useStartPageTaskFact } from './use-start-page-task'

export function useStartPageTaskTarget({
  scope,
  contacts,
  noProject,
  card,
  group,
  chat,
  hasAgent
}: {
  scope: string | null
  contacts: ReturnType<typeof useStartPageContacts>
  noProject: NoProjectChoice
  card: ComposerCardProps
  group: boolean
  chat: boolean
  hasAgent: boolean
}) {
  const contact = contacts.picked
  const hostId =
    contact?.hostId ?? (noProject.active ? noProject.hostId : card.selectedRepoExecutionHostId)
  const startsVm = !noProject.active && Boolean(card.selectedEphemeralVmRecipeId)
  // A group's folder can run in WSL, which only its members tell.
  const skillHostId = !contact && (startsVm || (!noProject.selected && group)) ? undefined : hostId
  const enabled = useBotsEnabled()
  const active = useAppStateViewActive()
  const supportsBots = enabled && (contact ? contact.kind === 'bot' : chat)
  const current = supportsBots ? skillHostId : null
  const blocked = useStartPageTaskFact(contact || hasAgent ? scope : null, ({ text, document }) => {
    if (!text.includes('[Bot: ')) {
      return false
    }
    if (!current) {
      return botMentionsAt(text).length > 0
    }
    // The same token can address a different bot after changing the launch computer.
    return (
      document?.content?.some((block) =>
        block.content?.some(
          (node) =>
            node.type === BOT_MENTION_NODE &&
            node.attrs?.pickedOnHost &&
            node.attrs.pickedOnHost !== current
        )
      ) ?? false
    )
  })
  return {
    blocked,
    task: {
      hostId,
      skillHostId,
      botMentionHostId: active && !blocked ? current : null,
      holdsFiles: contact
        ? contacts.holdsFiles
        : noProject.active
          ? noProject.hostId === LOCAL_EXECUTION_HOST_ID
          : !startsVm && (hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
    }
  }
}
