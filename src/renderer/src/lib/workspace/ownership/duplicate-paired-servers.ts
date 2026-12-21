/**
 * Saved servers that are one machine paired twice. Each publishes the same workspaces, so a write to
 * any of them is ambiguous until the user removes one entry.
 */
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { translate } from '@/i18n/i18n'
import { getWorktreeRemovalAmbiguousError } from '@/store/slices/worktrees/listing/worktree-slice-constants'

type DuplicateServerEnvironment = Pick<
  PublicKnownRuntimeEnvironment,
  'id' | 'name' | 'hostKeyFingerprint' | 'orcadDeployment'
>

type WorkspaceOwnerRow = { id: string; hostId?: string; runtimeOwnerEnvironmentId?: string }

export type DuplicateServerState = {
  runtimeEnvironments?: readonly DuplicateServerEnvironment[]
  worktreesByRepo?: Record<string, readonly WorkspaceOwnerRow[]>
  detectedWorktreesByRepo?: Record<string, { worktrees: readonly WorkspaceOwnerRow[] }>
  folderWorkspaces?: readonly {
    id: string
    executionHostId?: string | null
    connectionId?: string | null
    projectGroupId?: string | null
  }[]
  projectGroups?: readonly { id: string; executionHostId?: string | null }[]
}

const EMPTY_DUPLICATE_PARTNERS: ReadonlyMap<string, DuplicateServerEnvironment> = new Map()
const duplicatePartnerIndexes = new WeakMap<
  readonly DuplicateServerEnvironment[],
  ReadonlyMap<string, DuplicateServerEnvironment>
>()

/** Maps each duplicated server's id to the first other server sharing its host key, once per catalog. */
export function firstDuplicatePairedServerById(
  environments: readonly DuplicateServerEnvironment[]
): ReadonlyMap<string, DuplicateServerEnvironment> {
  const cached = duplicatePartnerIndexes.get(environments)
  if (cached) {
    return cached
  }
  const firstTwo = new Map<string, [DuplicateServerEnvironment, DuplicateServerEnvironment?]>()
  let hasDuplicate = false
  for (const env of environments) {
    if (!env.hostKeyFingerprint) {
      continue
    }
    const pair = firstTwo.get(env.hostKeyFingerprint)
    if (!pair) {
      firstTwo.set(env.hostKeyFingerprint, [env])
    } else if (!pair[1] && pair[0].id !== env.id) {
      pair[1] = env
      hasDuplicate = true
    }
  }
  if (!hasDuplicate) {
    duplicatePartnerIndexes.set(environments, EMPTY_DUPLICATE_PARTNERS)
    return EMPTY_DUPLICATE_PARTNERS
  }
  const partners = new Map<string, DuplicateServerEnvironment>()
  for (const env of environments) {
    const pair = env.hostKeyFingerprint ? firstTwo.get(env.hostKeyFingerprint) : undefined
    if (pair?.[1] && !partners.has(env.id)) {
      partners.set(env.id, pair[0].id === env.id ? pair[1] : pair[0])
    }
  }
  duplicatePartnerIndexes.set(environments, partners)
  return partners
}

type PublisherRow = { hostId?: string | null; runtimeOwnerEnvironmentId?: string }

type Publisher = {
  /** A paired server's id, or a distinct marker for any other host, so it can never match a twin. */
  publisher: string
  /** Where the workspace lives behind the publisher: the server itself, or a target it proxies. */
  place: string
}

function publisherOf(row: PublisherRow): Publisher {
  const host = parseExecutionHostId(row.hostId ?? undefined)
  const environmentId =
    row.runtimeOwnerEnvironmentId ?? (host?.kind === 'runtime' ? host.environmentId : undefined)
  const place = host?.kind === 'runtime' ? 'server' : (row.hostId ?? 'unstamped')
  return environmentId
    ? { publisher: `env:${environmentId}`, place }
    : { publisher: `host:${row.hostId ?? 'unstamped'}`, place }
}

function workspacePublishers(
  state: DuplicateServerState,
  workspaceId: string
): { publishers: Set<string>; places: Set<string> } {
  const publishers = new Set<string>()
  const places = new Set<string>()
  const add = (row: PublisherRow) => {
    const entry = publisherOf(row)
    publishers.add(entry.publisher)
    places.add(entry.place)
  }
  for (const rows of Object.values(state.worktreesByRepo ?? {})) {
    rows.filter((row) => row.id === workspaceId).forEach(add)
  }
  for (const { worktrees } of Object.values(state.detectedWorktreesByRepo ?? {})) {
    worktrees.filter((row) => row.id === workspaceId).forEach(add)
  }
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    for (const folder of state.folderWorkspaces ?? []) {
      if (folder.id !== scope.folderWorkspaceId) {
        continue
      }
      // Why the group: an unstamped folder takes its host from its project group.
      const inherited =
        !folder.executionHostId?.trim() && !folder.connectionId?.trim()
          ? (state.projectGroups ?? []).filter((group) => group.id === folder.projectGroupId)
          : []
      if (inherited.length > 0) {
        inherited.forEach((group) => add({ hostId: group.executionHostId }))
      } else {
        add({ hostId: folder.executionHostId })
      }
    }
  }
  return { publishers, places }
}

/** Name twins only if every publisher shares one server host key and one target; removing a twin must actually resolve the ambiguity. */
export function findDuplicatePairedServersForWorkspace(
  state: DuplicateServerState,
  workspaceId: string
): [string, string] | null {
  const { publishers, places } = workspacePublishers(state, workspaceId)
  if (places.size !== 1) {
    return null
  }
  const environments = [...publishers].map((publisher) =>
    (state.runtimeEnvironments ?? []).find((environment) => `env:${environment.id}` === publisher)
  )
  const [first, second] = environments
  const key = first?.hostKeyFingerprint
  if (!first || !second || !key) {
    return null
  }
  return environments.every((environment) => environment?.hostKeyFingerprint === key)
    ? [first.name, second.name]
    : null
}

// Refreshing cannot fix a server paired twice; name that remedy while retaining generic advice for other ambiguity.
export function ambiguousWorkspaceOwnerMessage(
  state: DuplicateServerState,
  workspaceId: string
): string {
  const duplicate = findDuplicatePairedServersForWorkspace(state, workspaceId)
  return duplicate
    ? translate(
        'auto.lib.duplicatePairedServers.ambiguousSameServer',
        '{{value0}} and {{value1}} are the same server paired twice. Remove one in Settings > Remote Orca Servers.',
        { value0: duplicate[0], value1: duplicate[1] }
      )
    : getWorktreeRemovalAmbiguousError()
}
