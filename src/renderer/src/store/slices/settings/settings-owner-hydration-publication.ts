import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorktreeVisibilityDefaults } from '#shared/repository/repo-types'
import {
  hydrateOwnerWorktreeVisibilityDefaults,
  type WorktreeVisibilityDefaultsByHost
} from './worktree-visibility-owner-settings'
import { migrateLegacyBrowserUseOptOut } from '@/lib/browser/browser-use-setup-state'

const completedOwnerVisibilityDefaultsHydration = Promise.resolve()
const ownerVisibilityDefaultsHydrationByStore = new WeakMap<AppStoreGet, Promise<void>>()
let settingsPublicationGeneration = 0
let publishedSettingsGeneration = 0
let ownerSettingsHydrationGeneration = 0
let invalidatedOwnerSettingsHydrationGeneration = 0
const invalidatedOwnerHydrationByHost = new Map<ExecutionHostId, number>()
let defaultHostChangeGeneration = 0
let defaultHostWrite: Promise<void> = Promise.resolve()

function mergeOwnerDefaultsIntoCurrentSettings(
  current: GlobalSettings | null,
  hydrated: GlobalSettings
): GlobalSettings {
  if (!current) {
    return hydrated
  }
  const { worktreeVisibilityDefaults } = hydrated
  const { worktreeVisibilityDefaults: _currentDefaults, ...currentWithoutDefaults } = current
  return worktreeVisibilityDefaults
    ? { ...current, worktreeVisibilityDefaults }
    : (currentWithoutDefaults as GlobalSettings)
}

// Why: hydration snapshots the whole cache; a save or load that landed meanwhile owns its entry.
function mergeHydratedOwnerDefaults(
  current: WorktreeVisibilityDefaultsByHost,
  atStart: WorktreeVisibilityDefaultsByHost,
  hydrated: WorktreeVisibilityDefaultsByHost
): WorktreeVisibilityDefaultsByHost {
  const next: Record<string, WorktreeVisibilityDefaults | null | undefined> = { ...current }
  const start: Readonly<Record<string, WorktreeVisibilityDefaults | null | undefined>> = atStart
  for (const [hostId, defaults] of Object.entries(hydrated)) {
    if (defaults !== start[hostId] && next[hostId] === start[hostId]) {
      next[hostId] = defaults
    }
  }
  return next
}

export type FetchSettingsOptions = {
  deferOwnerWorktreeVisibilityDefaults?: boolean
  /** Only for a successful local read that passed the publication fence. */
  onLocalSettingsRead?: (settings: GlobalSettings) => void
}

export function observeSettingsPublication(): () => boolean {
  const settingsGeneration = settingsPublicationGeneration
  const hostGeneration = defaultHostChangeGeneration
  return () =>
    settingsGeneration === settingsPublicationGeneration &&
    hostGeneration === defaultHostChangeGeneration
}

// Why: saves and reads never change the default host, so only a newer host choice supersedes one.
export function createDefaultHostChangeFence(): () => boolean {
  const generation = ++defaultHostChangeGeneration
  return () => generation === defaultHostChangeGeneration
}

// Why: main can finish two host writes out of order, so a newer choice waits for the one in flight.
export function awaitDefaultHostWrite(): Promise<void> {
  return defaultHostWrite
}

export function trackDefaultHostWrite<T>(write: Promise<T>): Promise<T> {
  defaultHostWrite = write.then(
    () => undefined,
    () => undefined
  )
  return write
}

type SettingsPublicationFenceOptions = {
  invalidateOwnerHydration?: boolean
  ownerHostId?: ExecutionHostId
}

export type SettingsPublicationFence = (options?: SettingsPublicationFenceOptions) => boolean

// Why: only an acknowledged publish supersedes older writes; a later failed write must not.
export function createSettingsPublicationFence(
  invalidateOwnerHydration = false
): SettingsPublicationFence {
  const generation = ++settingsPublicationGeneration
  return (options) => {
    if (generation < publishedSettingsGeneration) {
      return false
    }
    publishedSettingsGeneration = generation
    if (options?.invalidateOwnerHydration ?? invalidateOwnerHydration) {
      if (options?.ownerHostId) {
        invalidatedOwnerHydrationByHost.set(options.ownerHostId, ownerSettingsHydrationGeneration)
      } else {
        invalidatedOwnerSettingsHydrationGeneration = ownerSettingsHydrationGeneration
        invalidatedOwnerHydrationByHost.clear()
      }
    }
    return true
  }
}

export function createOwnerSettingsHydrationFence(): (ownerHostId: ExecutionHostId) => boolean {
  const generation = ++ownerSettingsHydrationGeneration
  return (ownerHostId) =>
    generation === ownerSettingsHydrationGeneration &&
    generation > invalidatedOwnerSettingsHydrationGeneration &&
    generation > (invalidatedOwnerHydrationByHost.get(ownerHostId) ?? 0)
}

export function registerPendingOwnerWorktreeVisibilityDefaultsHydration(
  get: AppStoreGet
): (restorePrevious?: boolean) => void {
  const previousHydration = ownerVisibilityDefaultsHydrationByStore.get(get)
  let settle!: () => void
  const hydration = new Promise<void>((resolve) => (settle = resolve))
  ownerVisibilityDefaultsHydrationByStore.set(get, hydration)
  return (restorePrevious = false) => {
    // Why: a fenced local read never reached the point where it superseded the prior owner hydration.
    if (
      restorePrevious &&
      previousHydration &&
      ownerVisibilityDefaultsHydrationByStore.get(get) === hydration
    ) {
      ownerVisibilityDefaultsHydrationByStore.set(get, previousHydration)
    }
    settle()
  }
}

export async function fetchSettingsWithOwnerHydration(args: {
  options?: FetchSettingsOptions
  set: AppStoreSet
  get: AppStoreGet
}): Promise<void> {
  const shouldPublishSettings = createSettingsPublicationFence()
  const settleOwnerHydration = registerPendingOwnerWorktreeVisibilityDefaultsHydration(args.get)
  let ownerHydrationStarted = false
  try {
    const localSettings = (await window.api.settings.get()) as GlobalSettings
    if (!shouldPublishSettings()) {
      return
    }
    const ownerVisibilityDefaultsHydration = startOwnerWorktreeVisibilityDefaultsHydration({
      settings: localSettings,
      deferPublication: args.options?.deferOwnerWorktreeVisibilityDefaults === true,
      shouldPublish: createOwnerSettingsHydrationFence(),
      set: args.set,
      get: args.get
    })
    ownerHydrationStarted = true
    void ownerVisibilityDefaultsHydration.then(
      () => settleOwnerHydration(),
      () => settleOwnerHydration()
    )
    args.options?.onLocalSettingsRead?.(localSettings)
    if (!args.options?.deferOwnerWorktreeVisibilityDefaults) {
      await ownerVisibilityDefaultsHydration
    }
    void migrateLegacyBrowserUseOptOut(localSettings, (updates) =>
      args.get().updateSettingsOrThrow(updates)
    )
  } catch (err) {
    console.error('Failed to fetch settings:', err)
  } finally {
    if (!ownerHydrationStarted) {
      settleOwnerHydration(true)
    }
  }
}

export function startOwnerWorktreeVisibilityDefaultsHydration(args: {
  settings: GlobalSettings
  deferPublication: boolean
  shouldPublish: (ownerHostId: ExecutionHostId) => boolean
  set: AppStoreSet
  get: AppStoreGet
}): Promise<void> {
  if (args.deferPublication) {
    args.set((state) => ({
      settings: args.settings,
      worktreeVisibilityDefaultsByHost: args.settings.worktreeVisibilityDefaults
        ? {
            ...state.worktreeVisibilityDefaultsByHost,
            [LOCAL_EXECUTION_HOST_ID]: args.settings.worktreeVisibilityDefaults
          }
        : state.worktreeVisibilityDefaultsByHost
    }))
  }
  const settingsAtHydrationStart = args.get().settings
  const defaultsByHostAtStart = args.get().worktreeVisibilityDefaultsByHost
  const hydration = hydrateOwnerWorktreeVisibilityDefaults(args.settings, defaultsByHostAtStart)
    .then((hydrated) => {
      if (!args.shouldPublish(hydrated.ownerHostId)) {
        return
      }
      args.set((state) => ({
        settings:
          state.settings === settingsAtHydrationStart
            ? hydrated.settings
            : mergeOwnerDefaultsIntoCurrentSettings(state.settings, hydrated.settings),
        worktreeVisibilityDefaultsByHost: mergeHydratedOwnerDefaults(
          state.worktreeVisibilityDefaultsByHost,
          defaultsByHostAtStart,
          hydrated.defaultsByHost
        ),
        worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId:
          hydrated.supportedRuntimeEnvironmentId,
        worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId:
          hydrated.sourceDefaultsSupportedRuntimeEnvironmentId
      }))
    })
    .catch((err) => console.error('Failed to fetch settings:', err))
  return hydration
}

export function awaitOwnerWorktreeVisibilityDefaultsHydration(get: AppStoreGet): Promise<void> {
  return (async () => {
    let hydration =
      ownerVisibilityDefaultsHydrationByStore.get(get) ?? completedOwnerVisibilityDefaultsHydration
    while (true) {
      await hydration
      const latest =
        ownerVisibilityDefaultsHydrationByStore.get(get) ??
        completedOwnerVisibilityDefaultsHydration
      if (latest === hydration) {
        return
      }
      hydration = latest
    }
  })()
}
