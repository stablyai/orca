import { useMemo, useState } from 'react'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useActivityThreadInputs } from '../../activity/threads/use-agent-pane-threads'
import { createSidebarThreadSelector } from './thread-inventory'
import { useThreadHistory } from './thread-history'
import type { DirectHosts } from './thread-record'
import { useBotWorkspaceCheck } from './use-bot-workspace-check'
import { useDeleteThread } from './use-delete-thread'
import { useThreadOpening } from './use-thread-opening'

const nothing = () => {}

/** Every thread this window knows, its saved history, and how to open or delete one. */
export function useThreadsEngine({
  onOpen,
  visible,
  threadListOnly,
  keepOpenThreads = false,
  directHosts
}: {
  onOpen: () => void
  visible: boolean
  threadListOnly: boolean
  /** Only closed threads settle on their own. */
  keepOpenThreads?: boolean
  /** Relayed WSL hosts also paired directly; a thread keeps one record across both routes. */
  directHosts?: DirectHosts
}) {
  const t = useTranslate()
  const hidden = useAppStoreFieldsWhen(
    !visible,
    ['pendingRevealWorktree', 'pendingRevealSidebarRow'],
    (state) => !state.pendingRevealWorktree && !state.pendingRevealSidebarRow,
    false
  )
  // Workspace cards already read live agents from their own projection.
  const historyOnly = hidden || !threadListOnly
  const inputs = useActivityThreadInputs(historyOnly ? 'history' : 'all', !historyOnly)
  const { storeData } = inputs
  const isBotWorkspace = useBotWorkspaceCheck()
  const [sidebarThreads] = useState(createSidebarThreadSelector)
  const { rows, workers, workerIndexes, handles, attentionIndex, layout, present } = useMemo(
    () => sidebarThreads(inputs, t('threads.untitled', 'New thread'), isBotWorkspace, historyOnly),
    [inputs, historyOnly, t, isBotWorkspace, sidebarThreads]
  )
  const history = useThreadHistory(
    rows,
    storeData,
    isBotWorkspace,
    workers,
    keepOpenThreads,
    directHosts
  )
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
    hidden,
    handles,
    attentionIndex,
    workerIndexes,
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
