import type { PreloadApi } from '../../../../../preload/api-types'
import type { PairedUiState } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { DEFAULT_ON_STATUS_BAR_FLAGS } from '../../../../../shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'

type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]
type DefaultOnStatusBarFlag = keyof typeof DEFAULT_ON_STATUS_BAR_FLAGS
type HostUiResponse = { ui?: PairedUiState } | undefined

const DEFAULT_HOST_KEY = '__default__'

// Single source of truth for default-on flags and items; TypeScript flags any new default automatically.
const DEFAULT_ON_STATUS_BAR_ENTRIES = [
  ['_portsStatusBarDefaultAdded', 'ports'],
  ['_kimiStatusBarDefaultAdded', 'kimi'],
  ['_minimaxStatusBarDefaultAdded', 'minimax'],
  ['_antigravityStatusBarDefaultRestored', 'antigravity'],
  ['_grokStatusBarDefaultAdded', 'grok'],
  ['_cursorStatusBarDefaultAdded', 'cursor'],
  ['_copilotStatusBarDefaultAdded', 'copilot'],
  ['_zcodeStatusBarDefaultAdded', 'zcode'],
  ['_museStatusBarDefaultAdded', 'muse'],
  ['_deepseekStatusBarDefaultAdded', 'deepseek'],
  ['_mistralVibeStatusBarDefaultAdded', 'mistral-vibe'],
  ['_gitBlameStatusBarDefaultAdded', 'git-blame']
] as const satisfies readonly (readonly [DefaultOnStatusBarFlag, StatusBarItem])[]

type MissingStatusBarFlag = Exclude<
  DefaultOnStatusBarFlag,
  (typeof DEFAULT_ON_STATUS_BAR_ENTRIES)[number][0]
>
const _assertAllStatusBarFlagsCovered: MissingStatusBarFlag extends never ? true : never = true
void _assertAllStatusBarFlagsCovered

const STRIPPABLE_STATUS_BAR_FLAG_KEYS: readonly (
  | DefaultOnStatusBarFlag
  | '_antigravityStatusBarDefaultAdded'
)[] = [...DEFAULT_ON_STATUS_BAR_ENTRIES.map(([flag]) => flag), '_antigravityStatusBarDefaultAdded']

const CORE_STATUS_BAR_ITEMS = ['claude', 'codex', 'opencode-go', 'ssh', 'resource-usage'] as const

// Items accepted by #54524-era hosts before copilot, deepseek, restored gemini, and mistral-vibe.
const LEGACY_BASELINE_STATUS_BAR_ITEMS: ReadonlySet<string> = new Set<StatusBarItem>([
  ...CORE_STATUS_BAR_ITEMS,
  'antigravity',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'zcode',
  'muse',
  'ports',
  'git-blame'
])

// Reverse chronological order so downgraded hosts recover without dropping older supported items.
const RECENT_STATUS_BAR_ITEMS_NEWEST_FIRST: readonly StatusBarItem[] = [
  'mistral-vibe',
  'gemini',
  'copilot'
]

type HostStatusBarCapabilities = {
  observedFlags: Set<DefaultOnStatusBarFlag>
  observedItems: Set<string>
  advertisedItems: Set<string>
  lastHostItems: string[] | undefined
}

const statusBarItemsEqual = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index])

function extractHostCapabilities(ui: PairedUiState): HostStatusBarCapabilities {
  const observedFlags = new Set<DefaultOnStatusBarFlag>()
  const lastHostItems = Array.isArray(ui.statusBarItems)
    ? ui.statusBarItems.filter((item: unknown): item is string => typeof item === 'string')
    : undefined
  const observedItems = new Set<string>(lastHostItems)
  const advertisedItems = new Set<string>([...CORE_STATUS_BAR_ITEMS, ...observedItems])
  for (const [flag, item] of DEFAULT_ON_STATUS_BAR_ENTRIES) {
    if (ui[flag] === true) {
      observedFlags.add(flag)
      advertisedItems.add(item)
    }
  }
  if (ui._antigravityStatusBarDefaultAdded === true) {
    advertisedItems.add('antigravity')
  }
  return { observedFlags, observedItems, advertisedItems, lastHostItems }
}

function mergeHostCapabilities(
  existing: HostStatusBarCapabilities,
  incoming: HostStatusBarCapabilities
): HostStatusBarCapabilities {
  return {
    observedFlags: new Set([...existing.observedFlags, ...incoming.observedFlags]),
    observedItems: new Set([...existing.observedItems, ...incoming.observedItems]),
    advertisedItems: new Set([...existing.advertisedItems, ...incoming.advertisedItems]),
    lastHostItems: incoming.lastHostItems ?? existing.lastHostItems
  }
}

const hasStatusBarDefaultFlag = (updates: UIUpdates): boolean =>
  STRIPPABLE_STATUS_BAR_FLAG_KEYS.some((key) => updates[key] !== undefined)

function omitStatusBarDefaultFlags(updates: UIUpdates): UIUpdates {
  const next: UIUpdates = { ...updates }
  for (const key of STRIPPABLE_STATUS_BAR_FLAG_KEYS) {
    delete next[key]
  }
  return next
}

function candidateImprovesHostItems(
  candidate: readonly StatusBarItem[],
  requested: readonly StatusBarItem[],
  hostReturnedItems: readonly string[]
): boolean {
  if (statusBarItemsEqual(hostReturnedItems, candidate)) {
    return false
  }
  const requestedSet = new Set<string>(requested)
  // Host still holds an item the user turned off; retrying with a compatible list removes it.
  if (hostReturnedItems.some((item) => !requestedSet.has(item))) {
    return true
  }
  const candidateSet = new Set<string>(candidate)
  // Every item on the host is wanted: never peel a wanted item the host already persisted.
  if (!hostReturnedItems.every((item) => candidateSet.has(item))) {
    return false
  }
  const returnedSet = new Set<string>(hostReturnedItems)
  return candidate.some((item) => !returnedSet.has(item))
}

function buildFallbackStatusBarCandidates(
  requested: readonly StatusBarItem[],
  caps: HostStatusBarCapabilities | undefined
): StatusBarItem[][] {
  const candidates: StatusBarItem[][] = []
  const pushUnique = (list: StatusBarItem[]) => {
    // Never turn a non-empty request into an explicit empty list that clears the host's status bar.
    if (
      (list.length === 0 && requested.length > 0) ||
      statusBarItemsEqual(list, requested) ||
      candidates.some((existing) => statusBarItemsEqual(existing, list))
    ) {
      return
    }
    candidates.push(list)
  }

  // First drop only items whose default-on flag is absent on a flag-emitting host, keeping unflagged items like gemini.
  if (caps && caps.observedFlags.size > 0) {
    const missingFlagged = new Set<string>()
    for (const [flag, item] of DEFAULT_ON_STATUS_BAR_ENTRIES) {
      if (!caps.observedFlags.has(flag) && !caps.observedItems.has(item)) {
        missingFlagged.add(item)
      }
    }
    if (missingFlagged.size > 0) {
      pushUnique(requested.filter((item) => !missingFlagged.has(item)))
    }
  }

  if (caps) {
    pushUnique(requested.filter((item) => caps.advertisedItems.has(item)))
  }

  // Peel recent additions for downgraded hosts whose persisted state still carries newer items.
  const peeled = new Set<string>()
  for (const recentItem of RECENT_STATUS_BAR_ITEMS_NEWEST_FIRST) {
    peeled.add(recentItem)
    pushUnique(requested.filter((item) => !peeled.has(item)))
  }
  pushUnique(requested.filter((item) => LEGACY_BASELINE_STATUS_BAR_ITEMS.has(item)))
  return candidates
}

function hostAppliedFilteredItems(
  returned: readonly string[],
  previous: readonly string[] | undefined,
  requested: readonly StatusBarItem[]
): boolean {
  if (previous === undefined || statusBarItemsEqual(returned, previous)) {
    return false
  }
  const requestedSet = new Set<string>(requested)
  return returned.every((item) => requestedSet.has(item))
}

export function webStatusBarHostKey(
  env: { id: string; pairingRevision?: number; createdAt: number } | null
): string | undefined {
  return env ? `${env.id}:${env.pairingRevision ?? env.createdAt}` : undefined
}

const isInvalidArgumentRpcError = (error: unknown): boolean =>
  error instanceof RuntimeRpcCallError && error.code === 'invalid_argument'

function abortedSendResult(initialSucceeded: boolean, lastError: unknown): undefined {
  if (initialSucceeded) {
    return undefined
  }
  throw lastError
}

const returnedStatusBarItems = (response: HostUiResponse): readonly string[] | undefined =>
  Array.isArray(response?.ui?.statusBarItems) ? response.ui.statusBarItems : undefined

/** Keeps paired web status-bar writes compatible with older hosts that drop or reject newer enum items or migration flags. */
export function createWebStatusBarCompat() {
  const capsByHost = new Map<string, HostStatusBarCapabilities>()
  const statusBarWriteSeqByHost = new Map<string, number>()

  const resolveHostKey = (hostKey: string | undefined) => hostKey ?? DEFAULT_HOST_KEY

  const observeHostRead = (hostKey: string | undefined, ui: PairedUiState): void => {
    capsByHost.set(resolveHostKey(hostKey), extractHostCapabilities(ui))
  }

  const observeHostWrite = (hostKey: string | undefined, ui: PairedUiState): void => {
    const key = resolveHostKey(hostKey)
    const incoming = extractHostCapabilities(ui)
    const existing = capsByHost.get(key)
    capsByHost.set(key, existing ? mergeHostCapabilities(existing, incoming) : incoming)
  }

  const send = async (
    hostKey: string | undefined,
    hostUpdates: UIUpdates,
    options: {
      sendRpc: (payload: UIUpdates) => Promise<HostUiResponse>
      isStillActive: () => boolean
    }
  ): Promise<HostUiResponse> => {
    const hasItems = Array.isArray(hostUpdates.statusBarItems)
    const hasFlags = hasStatusBarDefaultFlag(hostUpdates)
    if (!hasItems && !hasFlags) {
      // Why: browser-only choices are already saved; an unreachable host must not leave them unsettled.
      return Object.keys(hostUpdates).length > 0 ? options.sendRpc(hostUpdates) : undefined
    }

    const key = resolveHostKey(hostKey)
    const priorHostItems = capsByHost.get(key)?.lastHostItems
    // Track sequence only for statusBarItems writes so flag-only writes cannot cancel item retries.
    const seq = hasItems ? (statusBarWriteSeqByHost.get(key) ?? 0) + 1 : undefined
    if (seq !== undefined) {
      statusBarWriteSeqByHost.set(key, seq)
    }
    const isCurrentWrite = () =>
      (seq === undefined || statusBarWriteSeqByHost.get(key) === seq) && options.isStillActive()

    let initialSucceeded = false
    let hostReturnedItems: readonly string[] | undefined
    let lastError: unknown = null

    try {
      const response = await options.sendRpc(hostUpdates)
      initialSucceeded = true
      if (response?.ui && isCurrentWrite()) {
        observeHostWrite(hostKey, response.ui)
      }
      hostReturnedItems = returnedStatusBarItems(response)
      if (
        !hasItems ||
        hostReturnedItems === undefined ||
        statusBarItemsEqual(hostReturnedItems, hostUpdates.statusBarItems!) ||
        // Host mutated its list to a subset of requested items (element-wise filtering); write applied.
        hostAppliedFilteredItems(hostReturnedItems, priorHostItems, hostUpdates.statusBarItems!)
      ) {
        return response
      }
    } catch (error) {
      if (!isInvalidArgumentRpcError(error)) {
        throw error
      }
      lastError = error
    }

    if (!isCurrentWrite()) {
      return abortedSendResult(initialSucceeded, lastError)
    }

    const withoutFlags = hasFlags ? omitStatusBarDefaultFlags(hostUpdates) : hostUpdates
    if (!hasItems) {
      if (Object.keys(withoutFlags).length === 0) {
        throw lastError
      }
      return options.sendRpc(withoutFlags)
    }

    const requestedItems = hostUpdates.statusBarItems!
    const fallbackItems = buildFallbackStatusBarCandidates(requestedItems, capsByHost.get(key))
    const itemAttempts: StatusBarItem[][] =
      !initialSucceeded && hasFlags ? [[...requestedItems], ...fallbackItems] : fallbackItems

    for (const candidate of itemAttempts) {
      if (!isCurrentWrite()) {
        return abortedSendResult(initialSucceeded, lastError)
      }
      if (
        initialSucceeded &&
        hostReturnedItems !== undefined &&
        !candidateImprovesHostItems(candidate, requestedItems, hostReturnedItems)
      ) {
        continue
      }

      const retryPayload: UIUpdates = initialSucceeded
        ? { statusBarItems: candidate }
        : { ...withoutFlags, statusBarItems: candidate }

      try {
        const response = await options.sendRpc(retryPayload)
        if (response?.ui && isCurrentWrite()) {
          observeHostWrite(hostKey, response.ui)
        }
        const returned = returnedStatusBarItems(response)
        if (
          returned === undefined ||
          statusBarItemsEqual(returned, candidate) ||
          hostAppliedFilteredItems(returned, hostReturnedItems ?? priorHostItems, candidate)
        ) {
          return response
        }
        // Other fields in retryPayload succeeded; continue retrying only statusBarItems.
        initialSucceeded = true
        hostReturnedItems = returned
      } catch (error) {
        if (!isInvalidArgumentRpcError(error)) {
          throw error
        }
        lastError = error
      }
    }

    return abortedSendResult(initialSucceeded, lastError)
  }

  return { observeHostRead, send }
}
