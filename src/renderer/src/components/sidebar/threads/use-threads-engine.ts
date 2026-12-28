import { useMemo } from 'react'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useTranslate } from '@/i18n/use-translate'
import { useAllAgentPaneThreads } from '../../activity/threads/use-agent-pane-threads'
import { sidebarThreads } from './sidebar-threads'
import { useThreadHistory } from './thread-history'
import { useBotWorkspaceCheck } from './use-bot-workspace-check'
import { useDeleteThread } from './use-delete-thread'
import { useThreadOpening } from './use-thread-opening'

const nothing = () => {}

/** Every thread this window knows, its saved history, and how to open or delete one. */
export function useThreadsEngine({
  onOpen,
  keepOpenThreads = false
}: {
  onOpen: () => void
  /** Only closed threads settle on their own. */
  keepOpenThreads?: boolean
}) {
  const t = useTranslate()
  const { allThreads, storeData } = useAllAgentPaneThreads({ inbox: true })
  const isBotWorkspace = useBotWorkspaceCheck()
  const names = useStructuredChatTabNames()
  const live = useMemo(
    () =>
      sidebarThreads(
        { allThreads, storeData },
        names,
        t('threads.untitled', 'New thread'),
        isBotWorkspace
      ),
    [allThreads, storeData, names, t, isBotWorkspace]
  )
  const history = useThreadHistory(live, storeData, isBotWorkspace, allThreads, keepOpenThreads)
  const { open, cancelReopen } = useThreadOpening({
    visible: true,
    folded: false,
    toggleFold: nothing,
    onOpen,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const { deleteThread } = useDeleteThread(history, cancelReopen)
  return { allThreads, storeData, isBotWorkspace, history, deleteThread, open, cancelReopen }
}
