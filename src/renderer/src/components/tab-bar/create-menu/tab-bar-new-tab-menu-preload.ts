import { useEffect } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { resolveChatProgramContext } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { holdChatProgramFacts } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { readHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import { useAppStore } from '@/store/index'
import { workspaceKindForWorktreeId } from '../../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const WARMUP_RELEASE_TIMEOUT_MS = 10_000
const IDLE_WARMUP_TIMEOUT_MS = 2_000
const IDLE_WARMUP_FALLBACK_DELAY_MS = 500
const inFlightWarmups = new Set<string>()

export const LazyTabBarNewTabMenuContent = lazyWithPreload(
  () =>
    import('./TabBarNewTabMenuContent').then((module) => ({
      default: module.TabBarNewTabMenuContent
    })),
  { reloadKey: 'tab-bar-new-tab-menu-content' }
)

function holdUntilFirstSnapshot(
  context: ReturnType<typeof resolveChatProgramContext>
): Promise<void> {
  const lease = holdChatProgramFacts(context)
  return new Promise<void>((resolve) => {
    let finished = false
    const done = (): void => {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timer)
      lease.release()
      resolve()
    }
    const timer = setTimeout(done, WARMUP_RELEASE_TIMEOUT_MS)
    void Promise.allSettled([lease.catalog, lease.first()]).then(done)
  })
}

function alreadyWarmed(context: ReturnType<typeof resolveChatProgramContext>): boolean {
  if (!context.target || context.runtimeId === undefined || context.hostCapabilities === null) {
    return false
  }
  return (
    readHostStructuredAgentAvailability(
      context.executionHostId,
      context.runtimeId,
      context.pairingRevision
    ).state === 'received'
  )
}

/** Preload the new-tab menu chunk and warm host agent availability on hover/focus before click. */
export function warmTabBarNewTabMenu(options: {
  worktreeId?: string
  showAgentLaunchItems?: boolean
}): void {
  LazyTabBarNewTabMenuContent.preload()
  if (options.showAgentLaunchItems === false) {
    return
  }
  const state = useAppStore.getState()
  const workspace = options.worktreeId
    ? {
        kind: workspaceKindForWorktreeId(options.worktreeId),
        worktreeId: options.worktreeId
      }
    : { kind: 'floating' as const }
  const context = resolveChatProgramContext(state, workspace)
  if (parseExecutionHostId(context.executionHostId)?.kind === 'local') {
    void state.ensureDetectedAgents(options.worktreeId)
  }
  if (alreadyWarmed(context)) {
    return
  }
  const revisionKey = context.revision
  if (inFlightWarmups.has(revisionKey)) {
    return
  }
  inFlightWarmups.add(revisionKey)
  void holdUntilFirstSnapshot(context)
    .then(async () => {
      if (context.runtimeId !== null || context.hostCapabilities !== null) {
        return
      }
      const next = resolveChatProgramContext(useAppStore.getState(), workspace)
      if (
        next.executionHostId === context.executionHostId &&
        next.runtimeId === context.runtimeId &&
        next.hostCapabilities !== null &&
        !alreadyWarmed(next) &&
        !inFlightWarmups.has(next.revision)
      ) {
        inFlightWarmups.add(next.revision)
        try {
          await holdUntilFirstSnapshot(next)
        } finally {
          inFlightWarmups.delete(next.revision)
        }
      }
    })
    .finally(() => {
      inFlightWarmups.delete(revisionKey)
    })
}

function scheduleIdleWarmup(warm: () => void): () => void {
  if (typeof requestIdleCallback !== 'function') {
    const timer = setTimeout(warm, IDLE_WARMUP_FALLBACK_DELAY_MS)
    return () => clearTimeout(timer)
  }
  const handle = requestIdleCallback(warm, { timeout: IDLE_WARMUP_TIMEOUT_MS })
  return () => cancelIdleCallback(handle)
}

/** Why: on Windows the availability check outlasts hover-to-click, so start it once the strip shows. */
export function useWarmTabBarNewTabMenuWhenIdle(
  worktreeId: string,
  showAgentLaunchItems: boolean | undefined
): void {
  useEffect(
    () => scheduleIdleWarmup(() => warmTabBarNewTabMenu({ worktreeId, showAgentLaunchItems })),
    [worktreeId, showAgentLaunchItems]
  )
}
