import { useMemo, useState } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useActivityThreadInputs } from '../../activity/threads/use-agent-pane-threads'
import { createSidebarThreadSelector } from './thread-inventory'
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
  const hidden = useAppStoreFields(
    ['sidebarOpen', 'pendingRevealWorktree', 'pendingRevealSidebarRow'],
    (state) => !state.sidebarOpen && !state.pendingRevealWorktree && !state.pendingRevealSidebarRow
  )
  const inputs = useActivityThreadInputs(hidden ? 'history' : 'all', !hidden)
  const { storeData } = inputs
  const isBotWorkspace = useBotWorkspaceCheck()
  const [sidebarThreads] = useState(createSidebarThreadSelector)
  const { rows, workers, handles, attentionIndex, layout, present } = useMemo(
    () => sidebarThreads(inputs, t('threads.untitled', 'New thread'), isBotWorkspace, hidden),
    [inputs, hidden, t, isBotWorkspace, sidebarThreads]
  )
  const history = useThreadHistory(rows, storeData, isBotWorkspace, workers, keepOpenThreads)
  const { open, cancelReopen } = useThreadOpening({
    visible: true,
    folded: false,
    toggleFold: nothing,
    onOpen,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const { deleteThread } = useDeleteThread(history, cancelReopen)
  return {
    handles,
    attentionIndex,
    layout,
    present,
    storeData,
    isBotWorkspace,
    history,
    deleteThread,
    open,
    cancelReopen
  }
}
