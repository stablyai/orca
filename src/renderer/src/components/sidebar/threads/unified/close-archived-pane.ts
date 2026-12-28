import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  recognizeCustomCliAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store'
import { probePtyRunningWork } from '@/components/terminal/tab-lifecycle/pty-running-work-probe'
import { RUNNING_CLOSE_PROBE_TIMEOUT_MS } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { createThreadOwnerChangeCheck } from '../start-thread'
import type { SavedThread, SidebarThread } from '../thread-record'

/** Whether a thread can come back once its pane is closed. */
export function canReopenThread(saved: SavedThread): boolean {
  return Boolean(
    !saved.pendingClose && (saved.chat || (saved.provider && isAiVaultAgent(saved.agent)))
  )
}

/** Whether the thread's terminal runs, or may run, something besides its agent, which closing would kill for good. */
export async function runsOtherWork({ paneKey }: SidebarThread): Promise<boolean> {
  const pane = parsePaneKey(paneKey)
  const { terminalLayoutsByTabId, agentStatusByPaneKey } = useAppStore.getState()
  const ptyId = pane && terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
  if (!ptyId) {
    return false
  }
  const agentLeft = !agentStatusByPaneKey.has(paneKey)
  const [probe] = await probePtyRunningWork([ptyId], { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS })
  if (!probe || probe.verdict === 'exited') {
    return false
  }
  const process = probe.foregroundProcess
  return (
    agentLeft ||
    process === undefined ||
    (!recognizeAgentProcess(process) &&
      !recognizeCustomCliAgentProcess(process) &&
      !isAgentForegroundWrapperProcess(process))
  )
}

/** Closes the pane of a thread just archived. False when the close could not be confirmed. */
export async function closeArchivedPane(
  thread: SidebarThread,
  record: SavedThread,
  /** The thread's record now, or undefined once it runs again. */
  idleRecord: () => SavedThread | undefined
): Promise<boolean> {
  const stale = createThreadOwnerChangeCheck(record.host)
  const stillArchived = () => {
    const now = idleRecord()
    return !stale() && now?.key === record.key && now.turn === record.turn && now.done === true
  }
  try {
    const { prepareThreadClose } = await import('../close-thread')
    const plan = await prepareThreadClose(thread, record)
    return await plan.close(() => {
      if (!stillArchived()) {
        throw new Error('Thread changed before close')
      }
      plan.check()
    })
  } catch {
    // Restored or prompted meanwhile: the pane stays on purpose.
    return !stillArchived()
  }
}
