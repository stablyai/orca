// The agents shared with this Orca account, as main publishes them. Each is a host the app reaches by
// its environment id, as a paired server (main signs in there with the share's key).
import { useSyncExternalStore } from 'react'
import type {
  SharedBotHostsState,
  SharedBotHostView,
  SharedBotRequestView
} from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { parseSharedFolderWorkspaceId } from '#shared/workspace/identity/shared-folder-workspace-id'
import { readBotHostListed, readHostBots } from '@/lib/bot-catalog-snapshot'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  applySharedHostMembership,
  indexSharedBotHosts,
  withSharedBotSidebarOrder
} from './shared-bot-host-index'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const NO_HOSTS = indexSharedBotHosts([])
const NO_REQUESTS: readonly SharedBotRequestView[] = []
let catalog = NO_HOSTS
let requests: readonly SharedBotRequestView[] = NO_REQUESTS
// Whether this account's Orca Cloud takes shares; null until it answers either way.
let sharing: boolean | null = null
// Until main first answers, the list says nothing about which shares are gone.
let hydrated = false
// Main's first answer, which catalogs listing every host wait for (none outside a desktop window).
let firstAnswer: Promise<void> = Promise.resolve()
const listeners = createListenerSet()
// Settles once main has said which agents are shared (a failed read never does), for readers that
// must not take "not listed yet" for "not shared".
let markListed = (): void => {}
let listed = new Promise<void>((resolve) => (markListed = resolve))
let hostsChanged: SharedBotHostsChanged = () => {}
type PendingOrderSave = { confirmed: number | undefined; pending: number; confirmedSeq: number }
const pendingOrderSaves = new Map<string, PendingOrderSave>()
let orderSaveSeq = 0

/** Called when the set of shared hosts changes (never for a link-state change alone), with the
 *  hosts whose share ended, after their projects stop being kept out of Projects. */
export type SharedBotHostsChanged = (endedEnvironmentIds: readonly string[]) => void

function setState(next: SharedBotHostsState): void {
  const before = catalog
  // Fail closed: only a host explicitly offering team sharing exposes shared hosts or requests.
  catalog = next.sharing === true ? indexSharedBotHosts(next.hosts) : NO_HOSTS
  for (const [environmentId, pending] of pendingOrderSaves) {
    const published = catalog.byEnvironment.get(environmentId)
    if (published) {
      pending.confirmed = published.sidebarOrder
    } else {
      pendingOrderSaves.delete(environmentId)
    }
  }
  requests = next.sharing === true && next.requests?.length ? next.requests : NO_REQUESTS
  sharing = next.sharing
  hydrated = true
  markListed()
  applySharedHostMembership(before, catalog, hostsChanged)
  listeners.notify()
}

/**
 * Follows main's list; a paired web window has no account of its own, so it never has any.
 * `onHostsChanged` is the one place the window reacts to shares arriving or ending.
 */
export function installSharedBotHostCatalog(
  onHostsChanged: SharedBotHostsChanged = () => {}
): () => void {
  hostsChanged = onHostsChanged
  let revision = 0
  let latest: Promise<void>
  const refresh = (): Promise<void> => {
    const request = ++revision
    const answer: Promise<void> = window.api.sharedBotHosts
      .list()
      .then(
        (state) => {
          if (request === revision) {
            setState(state)
          }
        },
        () => {}
      )
      .then(() => (answer === latest ? undefined : latest))
    latest = answer
    return answer
  }
  const stop = window.api.sharedBotHosts.onChanged((state) => {
    revision++
    setState(state)
  })
  const off = window.api.ssh?.onBackendConnectionChanged?.((connected) => {
    revision++
    if (connected) {
      void refresh()
    }
  })
  firstAnswer = refresh()
  return () => {
    revision++
    off?.()
    stop()
    firstAnswer = Promise.resolve()
    const before = catalog
    catalog = NO_HOSTS
    requests = NO_REQUESTS
    pendingOrderSaves.clear()
    sharing = null
    hydrated = false
    listed = new Promise<void>((resolve) => (markListed = resolve))
    applySharedHostMembership(before, catalog, hostsChanged)
    hostsChanged = () => {}
    listeners.notify()
  }
}

/** Whether main has said which agents are shared with this account, so a missing one is gone. */
export function sharedBotHostsHydrated(): boolean {
  return hydrated
}

/** Settles once main has first answered (or failed to), so a listing of every host includes these. */
export function sharedBotHostsAnswered(): Promise<void> {
  return firstAnswer
}

export function readSharedBotHosts(): readonly SharedBotHostView[] {
  return catalog.views
}

export function readSharedBotRequests(): readonly SharedBotRequestView[] {
  return requests
}

/** The shared hosts' environment ids once main has said which are; null before then (or after a
 *  failed read), so no caller takes "not listed yet" for "not shared". A paired web window keeps none. */
export function listedSharedBotHostEnvironmentIds(): readonly string[] | null {
  if (isPairedWebClientWindow()) {
    return []
  }
  return hydrated ? catalog.views.map((view) => view.environmentId) : null
}

export const subscribeSharedBotHosts = listeners.subscribe

/** Whether a target is a shared agent's host, which main reaches over its share link. */
export function sharedBotHostFor(target: RuntimeClientTarget): SharedBotHostView | null {
  return target.kind === 'environment'
    ? (catalog.byEnvironment.get(target.environmentId) ?? null)
    : null
}

/** Whether `environmentId` is a shared agent's host, once main has said which are: before then (or
 *  after a failed read) it waits, never answering "not shared". A paired web window keeps none. */
export async function isSharedBotHostOnceListed(environmentId: string): Promise<boolean> {
  if (isPairedWebClientWindow()) {
    return false
  }
  await listed
  return catalog.byEnvironment.has(environmentId)
}

/** Whether `environmentId` may be a shared agent's host: one listed, or any before main has said which
 *  are. A paired web window keeps no shares of its own. */
export function maybeSharedBotHost(environmentId: string): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  return !hydrated || catalog.byEnvironment.has(environmentId)
}

/** The shared agent's host a bot's host id names, or null for this computer's or a paired server's. */
export function sharedBotHostOf(hostId: ExecutionHostId): SharedBotHostView | null {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime'
    ? sharedBotHostFor({ kind: 'environment', environmentId: parsed.environmentId })
    : null
}

/** The user opened something on this host: main ends any wait after a refusal. */
export function dialSharedBotHostNow(hostId: ExecutionHostId): void {
  const shared = sharedBotHostOf(hostId)
  if (shared && shared.link !== 'live') {
    void window.api.sharedBotHosts.dialHeldNow?.({ environmentId: shared.environmentId })
  }
}

/** `sharedBotHostOf` as a yes/no, for filters that skip shared agents' hosts. */
export function isSharedBotHost(hostId: ExecutionHostId): boolean {
  return sharedBotHostOf(hostId) !== null
}

/** A folder row as the store or a session write holds it. */
export type AgentHomeRow = {
  id: string
  connectionId?: string | null
  executionHostId?: string | null
}

/** What a caller knows of a Home: the host it names (chosen, saved or active), this window's folder
 *  rows, and the agent a person view names, which stands in until its host's agent list lands. */
export type AgentHomeContext = {
  current?: ExecutionHostId | null
  rows?: readonly AgentHomeRow[]
  botId?: string
}

/** The shares whose agent's Home is `folderWorkspaceId`, in the share list's order. */
function homeShares(
  folderWorkspaceId: string,
  botId: string | undefined,
  rows: readonly AgentHomeRow[] | undefined
): SharedBotHostView[] {
  const scoped = parseSharedFolderWorkspaceId(folderWorkspaceId)
  if (scoped) {
    return catalog.views.filter((view) => view.shareId === scoped.shareId)
  }
  const heldByNonShare =
    rows?.some(
      (row) => row.id === folderWorkspaceId && !isSharedBotHost(getRepoExecutionHostId(row))
    ) ?? false
  return catalog.views.filter((view) => {
    const hostId = toRuntimeExecutionHostId(view.environmentId)
    return (
      readHostBots(hostId).some((bot) => bot.folderWorkspaceId === folderWorkspaceId) ||
      (!heldByNonShare && botId !== undefined && view.botId === botId && !readBotHostListed(hostId))
    )
  })
}

/**
 * The host a shared agent's Home (`folder:<id>`) should be on instead of `context.current`, or null
 * when the caller's host stands: any other workspace, the owner's own Homes, a live share serving the
 * Home already chosen, a row this window holds on this computer or a paired server, or no live share
 * to move to. Otherwise the first live share serving it, so an ended share or a guessed `local` heals.
 */
export function agentHomeHostId(
  worktreeId: string,
  context: AgentHomeContext = {}
): ExecutionHostId | null {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type !== 'folder') {
    return null
  }
  const shares = homeShares(scope.folderWorkspaceId, context.botId, context.rows)
  if (shares.length === 0) {
    return null
  }
  const live = shares.filter((view) => view.link === 'live')
  const { current } = context
  if (current) {
    if (live.some((view) => toRuntimeExecutionHostId(view.environmentId) === current)) {
      return null
    }
    const isShare = catalog.views.some(
      (view) => toRuntimeExecutionHostId(view.environmentId) === current
    )
    const holdsRow = context.rows?.some(
      (row) => row.id === scope.folderWorkspaceId && getRepoExecutionHostId(row) === current
    )
    if (!isShare && holdsRow) {
      return null
    }
  }
  return live.length > 0 ? toRuntimeExecutionHostId(live[0].environmentId) : null
}

/** The host a Home runs on when nothing names one: its live share's, else the row this window holds,
 *  else this computer, as an owner's own Home is. */
export function agentHomeOwnerHostId(
  worktreeId: string,
  context: Omit<AgentHomeContext, 'current'> = {}
): ExecutionHostId {
  const scope = parseWorkspaceKey(worktreeId)
  const row =
    scope?.type === 'folder'
      ? context.rows?.find((candidate) => candidate.id === scope.folderWorkspaceId)
      : undefined
  return (
    agentHomeHostId(worktreeId, context) ??
    (row ? getRepoExecutionHostId(row) : LOCAL_EXECUTION_HOST_ID)
  )
}

/** The one gate on every sharing entry: true only once this account's Orca Cloud answered its shares
 *  route, so an older cloud (or none, or a paired web window) never offers sharing that would fail. */
export function readTeamSharingOffered(): boolean {
  return sharing === true
}

export function useTeamSharingOffered(): boolean {
  return useSyncExternalStore(subscribeSharedBotHosts, readTeamSharingOffered)
}

const NO_SHARED_REQUESTS: readonly SharedBotRequestView[] = []
const readNoSharedRequests = (): readonly SharedBotRequestView[] => NO_SHARED_REQUESTS

/** The shares offered to this account that wait for its Accept or Decline. */
export function useSharedBotRequests(enabled = true): readonly SharedBotRequestView[] {
  return useSyncExternalStore(
    enabled ? subscribeSharedBotHosts : subscribeToNothing,
    enabled ? readSharedBotRequests : readNoSharedRequests
  )
}

export function useSharedBotHosts(): readonly SharedBotHostView[] {
  return useSyncExternalStore(subscribeSharedBotHosts, readSharedBotHosts)
}

function useSharedHostValue<T>(
  hostId: ExecutionHostId | undefined,
  select: (host: SharedBotHostView | null) => T
): T {
  const parsed = parseExecutionHostId(hostId)
  const id = parsed?.kind === 'runtime' ? parsed.environmentId : null
  return useSyncExternalStore(id ? subscribeSharedBotHosts : subscribeToNothing, () =>
    select(id ? (catalog.byEnvironment.get(id) ?? null) : null)
  )
}

export function useIsSharedBotHost(hostId: ExecutionHostId | undefined): boolean {
  return useSharedHostValue(hostId, (host) => host !== null)
}

/** The name of an agent no longer shared, while its row is still shown; null for any other host. */
export function useEndedSharedBotName(environmentId: string | null): string | null {
  const hostId = environmentId === null ? undefined : toRuntimeExecutionHostId(environmentId)
  return useSharedHostValue(hostId, (host) => (host?.ended ? host.botName : null))
}

/** Why an agent still shared with this account can't be used for now: its owner left the team. */
export function useSharedBotOwnerLeaving(environmentId: string | null): BotOwnerLeft | null {
  const hostId = environmentId === null ? undefined : toRuntimeExecutionHostId(environmentId)
  return useSharedHostValue(hostId, (host) => host?.ownerLeaving ?? null)
}

/** `sharedBotHostOf`, followed for its changes. */
export function useSharedBotHostOf(hostId: ExecutionHostId): SharedBotHostView | null {
  return useSharedHostValue(hostId, (host) => host)
}

function applySidebarOrder(environmentId: string, sidebarOrder: number | undefined): void {
  const next = withSharedBotSidebarOrder(catalog, environmentId, sidebarOrder)
  if (next !== catalog) {
    catalog = next
    listeners.notify()
  }
}

/** Saves this viewer's sidebar order for a shared agent locally, updating the list immediately. */
export async function setSharedBotSidebarOrder(
  hostId: ExecutionHostId,
  sidebarOrder: number
): Promise<void> {
  const existing = sharedBotHostOf(hostId)
  if (!existing) {
    return
  }
  const { environmentId } = existing
  applySidebarOrder(environmentId, sidebarOrder)
  const save = window.api.sharedBotHosts?.setSidebarOrder
  if (!save) {
    return
  }
  const pending = pendingOrderSaves.get(environmentId) ?? {
    confirmed: existing.sidebarOrder,
    pending: 0,
    confirmedSeq: 0
  }
  const seq = ++orderSaveSeq
  pending.pending += 1
  pendingOrderSaves.set(environmentId, pending)
  let failed = false
  try {
    if (!(await save({ environmentId, sidebarOrder }))) {
      throw new Error('Could not save shared agent order')
    }
    if (seq > pending.confirmedSeq) {
      pending.confirmed = sidebarOrder
      pending.confirmedSeq = seq
    }
  } catch (error) {
    failed = true
    throw error
  } finally {
    pending.pending -= 1
    if (pending.pending === 0 && pendingOrderSaves.get(environmentId) === pending) {
      pendingOrderSaves.delete(environmentId)
      if (failed) {
        applySidebarOrder(environmentId, pending.confirmed)
      }
    }
  }
}
