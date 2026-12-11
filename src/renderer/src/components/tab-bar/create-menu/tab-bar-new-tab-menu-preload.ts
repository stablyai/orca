import { useEffect } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { usePreloadAfterInputQuiet } from '@/app-shell/startup/use-preload-after-input-quiet'
import { scheduleAfterInputQuiet } from '@/lib/window-activity/input-quiet-scheduler'
import { useAppStore } from '@/store/index'
import { workspaceKindForWorktreeId } from '../../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY as AVAILABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  buildAgentLaunchRouteInput,
  type ProspectiveWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { hostChatAnswer } from '@/lib/agent-session/launch/routing/new-tab-agent-menu-rows'
import { resolveChatProgramContext } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { holdChatProgramFacts } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import {
  ensureDetectedAgentsForWorktree,
  readAgentInventoryForWorktree
} from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { readHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import { hostStructuredAgentsCatalogUnlearned } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import {
  ensureAgentLaunchPreferences,
  readAnsweredAgentLaunchPreferencesForWorkspace
} from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'

const WARMUP_HOLD_TIMEOUT_MS = 15_000
const inflightChatWarmups = new Map<string, Promise<void>>()
const inflightPreferenceWarmups = new Map<string, Promise<void>>()

export const LazyTabBarNewTabMenuContent = lazyWithPreload(
  () =>
    import('./TabBarNewTabMenuContent').then((module) => ({
      default: module.TabBarNewTabMenuContent
    })),
  { reloadKey: 'tab-bar-new-tab-menu-content' }
)

async function warmChatProgramFacts(workspace: ProspectiveWorkspace): Promise<void> {
  let state = useAppStore.getState()
  const routeInput = buildAgentLaunchRouteInput(state, { agent: 'claude', workspace })
  if (hostChatAnswer(routeInput) === 'no-chats') {
    return
  }
  let context = resolveChatProgramContext(state, workspace)
  if (context.runtimeId === null && context.hostCapabilities === null) {
    await ensureLocalRuntimeCapabilities().catch(() => null)
    state = useAppStore.getState()
    context = resolveChatProgramContext(state, workspace)
  }
  if (!context.target || context.runtimeId === undefined || !context.hostCapabilities) {
    return
  }
  const needsAvailability =
    context.hostCapabilities.includes(AVAILABILITY) &&
    readHostStructuredAgentAvailability(
      context.executionHostId,
      context.runtimeId,
      context.pairingRevision
    ).state === 'pending'
  const needsCatalog = hostStructuredAgentsCatalogUnlearned(
    context.executionHostId,
    context.runtimeId,
    context.hostCapabilities
  )
  if (!needsAvailability && !needsCatalog) {
    return
  }
  const dedupeKey = context.revision
  const existing = inflightChatWarmups.get(dedupeKey)
  if (existing) {
    return existing
  }
  const task = (async () => {
    const held = holdChatProgramFacts(context)
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        Promise.allSettled([held.catalog, held.first()]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, WARMUP_HOLD_TIMEOUT_MS)
        })
      ])
    } finally {
      if (timer !== null) {
        clearTimeout(timer)
      }
      held.release()
    }
  })().finally(() => {
    if (inflightChatWarmups.get(dedupeKey) === task) {
      inflightChatWarmups.delete(dedupeKey)
    }
  })
  inflightChatWarmups.set(dedupeKey, task)
  return task
}

async function warmRemotePreferences(workspace: ProspectiveWorkspace): Promise<void> {
  const state = useAppStore.getState()
  if (readAnsweredAgentLaunchPreferencesForWorkspace(state, workspace) !== null) {
    return
  }
  const key = workspace.worktreeId ?? workspace.repoId ?? 'floating'
  const existing = inflightPreferenceWarmups.get(key)
  if (existing) {
    return existing
  }
  const task = (async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), WARMUP_HOLD_TIMEOUT_MS)
    try {
      await ensureAgentLaunchPreferences(useAppStore.getState(), workspace, controller.signal)
    } catch {
      // Best-effort warmup; opening the menu retries with a live subscription.
    } finally {
      clearTimeout(timer)
    }
  })().finally(() => {
    if (inflightPreferenceWarmups.get(key) === task) {
      inflightPreferenceWarmups.delete(key)
    }
  })
  inflightPreferenceWarmups.set(key, task)
  return task
}

/** Warm + menu inventory, chat availability, and remote preferences once, then release holds. */
export async function warmNewTabAgentMenuData(worktreeId?: string | null): Promise<void> {
  try {
    const state = useAppStore.getState()
    const normalizedWorktreeId = worktreeId ?? null
    const workspace: ProspectiveWorkspace = normalizedWorktreeId
      ? {
          kind: workspaceKindForWorktreeId(normalizedWorktreeId),
          worktreeId: normalizedWorktreeId
        }
      : { kind: 'floating' }
    const tasks: Promise<unknown>[] = []

    const inventory = normalizedWorktreeId
      ? readAgentInventoryForWorktree(state, normalizedWorktreeId)
      : state.readLocalAgentInventory(null)
    if (inventory.ids === null && inventory.state === 'pending') {
      const resolved = resolveChatProgramContext(state, workspace)
      const isLocal =
        resolved.executionHostId === LOCAL_EXECUTION_HOST_ID || !resolved.executionHostId
      // Respect WSL E9: never re-probe a stopped distro in the background; opening retries once.
      if (!isLocal || state.readLocalAgentInventoryRefusal(normalizedWorktreeId) === null) {
        tasks.push(
          ensureDetectedAgentsForWorktree(state, normalizedWorktreeId).catch(() => undefined)
        )
      }
    }

    tasks.push(warmChatProgramFacts(workspace).catch(() => undefined))

    const resolved = resolveChatProgramContext(state, workspace)
    if (resolved.executionHostId && resolved.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      tasks.push(warmChatProgramFacts({ kind: 'floating' }).catch(() => undefined))
      tasks.push(warmRemotePreferences(workspace))
    }

    await Promise.all(tasks)
  } catch {
    // Best-effort warmup must never surface unhandled errors.
  }
}

/** Preload the + menu chunk and warm its agent data on hover, focus, or post-boot quiet. */
export function warmTabBarNewTabMenu(worktreeId?: string | null): void {
  LazyTabBarNewTabMenuContent.preload()
  void warmNewTabAgentMenuData(worktreeId)
}

/** Preloads the + menu chunk and warms the active workspace's host once startup input settles. */
export function usePreloadTabBarNewTabMenu(): void {
  usePreloadAfterInputQuiet(LazyTabBarNewTabMenuContent.preload)
  useEffect(() => {
    let cancelScheduled: (() => void) | null = null
    const scheduleWarmup = (worktreeId: string | null): void => {
      cancelScheduled?.()
      cancelScheduled = scheduleAfterInputQuiet(
        () => {
          cancelScheduled = null
          void warmNewTabAgentMenuData(worktreeId)
        },
        {
          delayMs: 500,
          quietMs: 300,
          idleTimeoutMs: 1_000,
          maxWaitMs: 2_000
        }
      )
    }
    scheduleWarmup(useAppStore.getState().activeWorktreeId)
    // Imperative store subscription avoids re-rendering memoized AppRootSurfaces on workspace switch.
    const unsubscribe = useAppStore.subscribe((state, previousState) => {
      if (state.activeWorktreeId !== previousState.activeWorktreeId) {
        scheduleWarmup(state.activeWorktreeId)
      }
    })
    return () => {
      cancelScheduled?.()
      unsubscribe()
    }
  }, [])
}
