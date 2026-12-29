import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isAgentForegroundProcess } from '#shared/agent-status/process/agent-process-recognition'
import { useAppStore } from '@/store'
import { shallow } from '@/store/shallow'
import { probePtyRunningWork } from '@/components/terminal/tab-lifecycle/pty-running-work-probe'
import { RUNNING_CLOSE_PROBE_TIMEOUT_MS } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { threadSurface } from '../thread-surface'
import { createThreadOwnerChangeCheck } from '../start-thread'
import type { SavedThread, SidebarThread } from '../thread-record'

/** Whether a thread can come back once its pane is closed. */
export function canReopenThread(saved: SavedThread): boolean {
  return Boolean(
    !saved.pendingClose && (saved.chat || (saved.provider && isAiVaultAgent(saved.agent)))
  )
}

/** A write can outlive the chat tab or PTY that the user marked done. */
export function prepareArchiveClose(thread: SidebarThread, record: SavedThread) {
  const original = threadSurface(thread.paneKey, record)
  const stale = createThreadOwnerChangeCheck(record.host)
  const current = () => !stale() && shallow(original, threadSurface(thread.paneKey, record))
  const canClose =
    canReopenThread(record) &&
    original &&
    (record.chat || (original.ptyId && original.createdAt === thread.tab.createdAt))
  return {
    current,
    run: (stillArchived: () => boolean, onDispatch: () => void) =>
      canClose
        ? closeArchivedPane(
            thread,
            record,
            original.ptyId ?? null,
            () => current() && stillArchived(),
            onDispatch
          )
        : ('skipped' as const)
  }
}

/** A shell may now run something besides its agent, which closing would kill for good. */
async function runsOtherWork(record: SavedThread, ptyId: string): Promise<boolean> {
  const [probe] = await probePtyRunningWork([ptyId], { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS })
  if (probe?.ptyId !== ptyId || probe.verdict === 'unverifiable') {
    return true
  }
  if (probe.verdict === 'exited') {
    return false
  }
  const entry = useAppStore.getState().agentStatusByPaneKey.get(record.pane)
  return (
    !entry ||
    (entry.agentType !== undefined && entry.agentType !== record.agent) ||
    (entry.providerSession !== undefined && entry.providerSession.id !== record.provider) ||
    (entry.turnStartedAt !== undefined && entry.turnStartedAt > (record.turn || record.at)) ||
    !isAiVaultAgent(record.agent) ||
    !isAgentForegroundProcess(probe.foregroundProcess, record.agent)
  )
}

/** Skipped panes stay open. Only a confirmed close needs a reopen on Undo. */
async function closeArchivedPane(
  thread: SidebarThread,
  record: SavedThread,
  ptyId: string | null,
  safe: () => boolean,
  onDispatch: () => void
): Promise<'closed' | 'skipped' | 'failed'> {
  try {
    const { prepareThreadClose } = await import('../close-thread')
    if (!safe()) {
      return 'skipped'
    }
    const plan = await prepareThreadClose(thread, record)
    if (ptyId && (plan.boundPtyId !== ptyId || !safe() || (await runsOtherWork(record, ptyId)))) {
      return 'skipped'
    }
    const closed = await plan.close(() => {
      if (!safe()) {
        throw new Error('Thread changed before close')
      }
      plan.check()
      onDispatch()
    })
    return closed ? 'closed' : 'failed'
  } catch {
    return safe() ? 'failed' : 'skipped'
  }
}
