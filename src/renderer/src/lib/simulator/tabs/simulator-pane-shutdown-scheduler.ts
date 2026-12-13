import { EMULATOR_SHUTDOWN_ACTIVE_DEVICE_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isTabOwnedByThisWindow,
  splitWindowsElsewhere,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import {
  acceptedEmulatorStreamSession,
  emulatorSessionStartedHere,
  noteEmulatorSessionStopped,
  releaseEmulatorStream
} from '@/lib/simulator/runtime/emulator-runtime-attach'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { useAppStore } from '@/store/index'
import { shouldShutdownSimulatorForPaneUnmountFromTabs } from './simulator-tab-shutdown'

type SimulatorTabReference = {
  id: string
  contentType: string
}

type SimulatorPaneShutdownOptions = {
  getTabsForWorktree?: (worktreeId: string) => SimulatorTabReference[]
  shutdownManagedSimulator?: (worktreeId: string) => unknown
  isWorkspaceOwned?: (worktreeId: string, tabId?: string) => boolean
  hasOtherWindowSimulatorTab?: (worktreeId: string, tabId?: string) => Promise<boolean> | boolean
}

type ScheduleSimulatorPaneShutdownOptions = SimulatorPaneShutdownOptions & {
  delayMs?: number
}

const DEFAULT_SHUTDOWN_GRACE_MS = 1_500

const pendingShutdownTimersByWorktree = new Map<string, ReturnType<typeof setTimeout>>()

function getUnifiedTabsForWorktree(worktreeId: string): SimulatorTabReference[] {
  return useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []
}

function executionHostIdForWorktree(worktreeId: string) {
  const environmentId = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)
  return environmentId ? toRuntimeExecutionHostId(environmentId) : undefined
}

function isTabOwnedForSimulatorShutdown(worktreeId: string, tabId?: string): boolean {
  return isTabOwnedByThisWindow(worktreeId, tabId, executionHostIdForWorktree(worktreeId))
}

async function hasSimulatorTabInOtherWindow(worktreeId: string, tabId?: string): Promise<boolean> {
  const executionHostId = executionHostIdForWorktree(worktreeId)
  if (splitWindowsElsewhere(worktreeId, executionHostId).length === 0) {
    return false
  }
  const listOtherWindowTabs =
    typeof window !== 'undefined' ? window.api?.ownership?.listOtherWindowTabs : undefined
  if (typeof listOtherWindowTabs !== 'function') {
    return false
  }
  try {
    const ref = workspaceRefForRenderer(worktreeId, executionHostId)
    const entries = await listOtherWindowTabs()
    return entries.some(
      (entry) =>
        entry.contentType === 'simulator' &&
        entry.hostId === ref.hostId &&
        entry.workspaceKey === ref.workspaceKey &&
        entry.tabId !== tabId
    )
  } catch {
    return false
  }
}

async function shutdownManagedSimulator(worktreeId: string): Promise<void> {
  const target = emulatorRuntimeTarget(worktreeId)
  const session = acceptedEmulatorStreamSession(worktreeId)
  const started = emulatorSessionStartedHere(worktreeId)
  try {
    // On a server only the session this desktop started is its to stop; an agent's may run there too.
    if (target.kind === 'environment' && !started) {
      return
    }
    // A server that ignores activeDevice would stop whichever session another client switched to.
    if (
      target.kind === 'environment' &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        EMULATOR_SHUTDOWN_ACTIVE_DEVICE_CAPABILITY
      ).catch(() => false))
    ) {
      return
    }
    await callRuntimeRpc(target, 'emulator.shutdown', {
      worktree: worktreeId,
      managedOnly: true,
      ...(started?.device ? { activeDevice: started.device } : {})
    })
    if (started) {
      noteEmulatorSessionStopped(worktreeId, started.generation)
    }
  } finally {
    if (session) {
      releaseEmulatorStream(worktreeId, session)
    }
  }
}

export async function shutdownManagedSimulatorIfNoPane(
  worktreeId: string,
  tabId?: string,
  options: SimulatorPaneShutdownOptions = {}
): Promise<boolean> {
  const isOwned = options.isWorkspaceOwned ?? isTabOwnedForSimulatorShutdown
  if (!isOwned(worktreeId, tabId)) {
    return false
  }
  const getTabsForWorktree = options.getTabsForWorktree ?? getUnifiedTabsForWorktree
  if (!shouldShutdownSimulatorForPaneUnmountFromTabs(getTabsForWorktree(worktreeId), tabId)) {
    return false
  }
  const hasOtherSimulator = options.hasOtherWindowSimulatorTab ?? hasSimulatorTabInOtherWindow
  if (await Promise.resolve(hasOtherSimulator(worktreeId, tabId))) {
    return false
  }
  // Re-verify ownership after the async cross-window lookup in case the tab moved while awaiting.
  if (!isOwned(worktreeId, tabId)) {
    return false
  }
  const shutdown = options.shutdownManagedSimulator ?? shutdownManagedSimulator
  await Promise.resolve(shutdown(worktreeId)).catch(() => {})
  return true
}

export function cancelPendingSimulatorPaneShutdown(worktreeId: string): void {
  const timer = pendingShutdownTimersByWorktree.get(worktreeId)
  if (!timer) {
    return
  }
  clearTimeout(timer)
  pendingShutdownTimersByWorktree.delete(worktreeId)
}

export function scheduleSimulatorPaneManagedShutdown(
  worktreeId: string,
  tabId?: string,
  options: ScheduleSimulatorPaneShutdownOptions = {}
): boolean {
  const isOwned = options.isWorkspaceOwned ?? isTabOwnedForSimulatorShutdown
  if (!isOwned(worktreeId, tabId)) {
    cancelPendingSimulatorPaneShutdown(worktreeId)
    return false
  }
  const getTabsForWorktree = options.getTabsForWorktree ?? getUnifiedTabsForWorktree
  if (!shouldShutdownSimulatorForPaneUnmountFromTabs(getTabsForWorktree(worktreeId), tabId)) {
    return false
  }

  cancelPendingSimulatorPaneShutdown(worktreeId)
  const delayMs = options.delayMs ?? DEFAULT_SHUTDOWN_GRACE_MS
  const shutdown = options.shutdownManagedSimulator ?? shutdownManagedSimulator
  const hasOtherSimulator = options.hasOtherWindowSimulatorTab
  const timer = setTimeout(() => {
    pendingShutdownTimersByWorktree.delete(worktreeId)
    if (!isOwned(worktreeId, tabId)) {
      return
    }
    if (!shouldShutdownSimulatorForPaneUnmountFromTabs(getTabsForWorktree(worktreeId), tabId)) {
      return
    }
    // Delay shutdown across brief close/reopen/move unmounts so replacement panes can reuse the stream.
    void shutdownManagedSimulatorIfNoPane(worktreeId, tabId, {
      getTabsForWorktree,
      shutdownManagedSimulator: shutdown,
      isWorkspaceOwned: isOwned,
      ...(hasOtherSimulator ? { hasOtherWindowSimulatorTab: hasOtherSimulator } : {})
    })
  }, delayMs)
  pendingShutdownTimersByWorktree.set(worktreeId, timer)
  return true
}
