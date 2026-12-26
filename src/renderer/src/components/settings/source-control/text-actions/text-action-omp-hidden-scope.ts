import type {
  RuntimeDiscoverCommitMessageModelsResult,
  RuntimeGitContext
} from '@/runtime/source-control/git/runtime-git-client-context'
import type { RuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  LOCAL_COMMIT_MESSAGE_HOST_KEY,
  RUNTIME_COMMIT_MESSAGE_HOST_KEY_PREFIX
} from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'

type ResolvedOmpScope = {
  scopeKey: string
  environmentId: string | undefined
}

type PairingIdentity = {
  revision: number | undefined
  registration: RuntimeEnvironmentRegistration | undefined
}

type DiscoveryScopeSnapshot = {
  cardScopeKey: string
  ompScopeKey: string | null
  pairingRevision: number | undefined
  pairingRegistration: RuntimeEnvironmentRegistration | undefined
}

type PendingDiscovery = {
  promise: Promise<ReadonlySet<string> | null>
}

type PendingOmpRef = {
  key: string
  entry: PendingDiscovery
}

type PendingKeyInput = {
  agent: TuiAgent
  hostKey: string
  remoteEnvironmentId?: string
  context: Pick<RuntimeGitContext, 'target' | 'worktreeId' | 'connectionId'>
  pairing: PairingIdentity
  allowOmpHiddenScope: boolean
}

export type TransientOmpHiddenState = {
  scopeKey: string
  pairingRevision: number | undefined
  pairingRegistration: RuntimeEnvironmentRegistration | undefined
  ids: ReadonlySet<string>
}

export type CardDiscoveryTracker = {
  scopeGen: number
  ompGen: number
  ompPending: PendingOmpRef | null
  seq: Partial<Record<TuiAgent, number>>
  scope: DiscoveryScopeSnapshot
}

function targetKey(target: RuntimeGitContext['target']): string {
  return target.kind === 'environment' ? `environment:${target.environmentId}` : target.kind
}

function samePairingIdentity(left: PairingIdentity, right: PairingIdentity): boolean {
  return left.revision === right.revision && left.registration === right.registration
}

function catalogWriteKey(
  remoteEnvironmentId: string | undefined,
  hostKey: string,
  agent: TuiAgent
): string {
  return JSON.stringify([
    remoteEnvironmentId ? `remote:${remoteEnvironmentId}` : 'local',
    hostKey,
    agent
  ])
}

export const EMPTY_HIDDEN_MODEL_IDS: ReadonlySet<string> = new Set()

export function firstWorktreeId(worktrees: readonly { id: string }[] | undefined): string | null {
  return worktrees?.[0]?.id ?? null
}

export function discoveryEnvironmentId(
  hostKey: string,
  remoteEnvironmentId?: string
): string | undefined {
  return (
    remoteEnvironmentId ??
    (hostKey.startsWith(RUNTIME_COMMIT_MESSAGE_HOST_KEY_PREFIX)
      ? hostKey.slice(RUNTIME_COMMIT_MESSAGE_HOST_KEY_PREFIX.length)
      : undefined)
  )
}

/** Remote global cards borrow an arbitrary first remote worktree as RPC transport, never as a global OMP scope. */
export function ompScopeForContext(
  hostKey: string,
  repoId: string | undefined,
  remoteEnvironmentId: string | undefined,
  context: RuntimeGitContext | null
): ResolvedOmpScope | null {
  if (
    !context ||
    remoteEnvironmentId ||
    context.connectionId ||
    (hostKey !== LOCAL_COMMIT_MESSAGE_HOST_KEY && !(repoId && context.worktreeId))
  ) {
    return null
  }
  const environmentId =
    context.target.kind === 'environment'
      ? context.target.environmentId
      : discoveryEnvironmentId(hostKey, remoteEnvironmentId)
  return {
    scopeKey: JSON.stringify([
      hostKey,
      repoId ?? null,
      targetKey(context.target),
      context.worktreeId ?? null
    ]),
    environmentId
  }
}

export function extractOmpHiddenModelIds(
  agent: TuiAgent,
  result: RuntimeDiscoverCommitMessageModelsResult,
  allowScope: boolean
): ReadonlySet<string> | null {
  if (
    agent !== 'omp' ||
    !allowScope ||
    !result.success ||
    result.catalogOrigin !== 'probe' ||
    result.models.length === 0
  ) {
    return null
  }
  const hidden = new Set(result.models.filter((model) => model.hidden).map((model) => model.id))
  // A valid OMP enabledModels filter leaves at least one model visible; hiding every row is ambiguous.
  return hidden.size > 0 && hidden.size < result.models.length ? hidden : null
}

export function matchesHiddenScope(
  state: TransientOmpHiddenState | null,
  scopeKey: string | null,
  pairing: PairingIdentity
): state is TransientOmpHiddenState {
  return (
    state !== null &&
    scopeKey !== null &&
    state.scopeKey === scopeKey &&
    state.pairingRevision === pairing.revision &&
    state.pairingRegistration === pairing.registration
  )
}

export function nextTransientOmpHiddenState(
  current: TransientOmpHiddenState | null,
  input: {
    hiddenIds: ReadonlySet<string> | null
    reqScope: ResolvedOmpScope | null
    liveScope: ResolvedOmpScope | null
    reqPairing: PairingIdentity
    livePairing: PairingIdentity
  }
): TransientOmpHiddenState | null {
  const { hiddenIds, reqScope, liveScope, reqPairing, livePairing } = input
  if (
    !reqScope ||
    !liveScope ||
    liveScope.scopeKey !== reqScope.scopeKey ||
    !samePairingIdentity(livePairing, reqPairing) ||
    !hiddenIds ||
    hiddenIds.size === 0
  ) {
    return null
  }
  if (
    matchesHiddenScope(current, reqScope.scopeKey, reqPairing) &&
    current.ids.size === hiddenIds.size &&
    [...hiddenIds].every((id) => current.ids.has(id))
  ) {
    return current
  }
  return {
    scopeKey: reqScope.scopeKey,
    pairingRevision: reqPairing.revision,
    pairingRegistration: reqPairing.registration,
    ids: hiddenIds
  }
}

export function reconcileTrackerScope(
  tracker: CardDiscoveryTracker,
  next: DiscoveryScopeSnapshot
): 'none' | 'omp' | 'card' {
  const prev = tracker.scope
  tracker.scope = next
  const cardChanged =
    prev.cardScopeKey !== next.cardScopeKey ||
    prev.pairingRevision !== next.pairingRevision ||
    prev.pairingRegistration !== next.pairingRegistration
  if (!cardChanged && prev.ompScopeKey === next.ompScopeKey) {
    return 'none'
  }
  tracker.ompGen += 1
  if (cardChanged) {
    tracker.scopeGen += 1
    return 'card'
  }
  return 'omp'
}

/** Coordinates shared in-flight discovery entries, entry-identity retirement, and monotonic catalog writes. */
export function createTextActionDiscoveryRegistry() {
  const pending = new Map<string, PendingDiscovery>()
  const latestWriteSeq = new Map<string, number>()
  const registrationTokens = new WeakMap<RuntimeEnvironmentRegistration, number>()
  let nextRegistrationToken = 1

  const tokenFor = (reg: RuntimeEnvironmentRegistration | undefined): number | null => {
    if (!reg) {
      return null
    }
    let token = registrationTokens.get(reg)
    if (token === undefined) {
      token = nextRegistrationToken++
      registrationTokens.set(reg, token)
    }
    return token
  }

  const pendingKey = (input: PendingKeyInput): string => {
    const token = tokenFor(input.pairing.registration)
    const suffix =
      token !== null
        ? `${input.pairing.revision ?? ''}#${token}`
        : input.pairing.revision !== undefined
          ? `${input.pairing.revision}`
          : ''
    const host = input.remoteEnvironmentId
      ? `remote:${input.remoteEnvironmentId}@${suffix}`
      : suffix
        ? `${input.hostKey}@${suffix}`
        : input.hostKey
    return input.agent === 'omp'
      ? JSON.stringify([
          host,
          input.agent,
          targetKey(input.context.target),
          input.context.worktreeId ?? null,
          input.context.connectionId ?? null,
          input.allowOmpHiddenScope
        ])
      : `${host} ${input.agent}`
  }

  const retire = (ref: PendingOmpRef | null): void => {
    if (ref && pending.get(ref.key) === ref.entry) {
      pending.delete(ref.key)
    }
  }

  return {
    pendingKey,
    retireOmp(tracker: CardDiscoveryTracker): void {
      retire(tracker.ompPending)
      tracker.ompPending = null
    },
    acquire(
      input: PendingKeyInput & {
        tracker: CardDiscoveryTracker
        readLivePairing: () => PairingIdentity
        run: (canWrite: () => boolean) => Promise<ReadonlySet<string> | null>
      }
    ): PendingDiscovery {
      const key = pendingKey(input)
      if (
        input.agent === 'omp' &&
        input.tracker.ompPending &&
        input.tracker.ompPending.key !== key
      ) {
        retire(input.tracker.ompPending)
        input.tracker.ompPending = null
      }
      let entry = pending.get(key)
      if (!entry) {
        const writeKey = catalogWriteKey(input.remoteEnvironmentId, input.hostKey, input.agent)
        const writeSeq = (latestWriteSeq.get(writeKey) ?? 0) + 1
        latestWriteSeq.set(writeKey, writeSeq)
        const canWrite = () =>
          latestWriteSeq.get(writeKey) === writeSeq &&
          samePairingIdentity(input.readLivePairing(), input.pairing)
        const started: PendingDiscovery = { promise: Promise.resolve(null) }
        started.promise = input.run(canWrite).finally(() => {
          if (pending.get(key) === started) {
            pending.delete(key)
          }
        })
        pending.set(key, started)
        entry = started
      }
      if (input.agent === 'omp') {
        input.tracker.ompPending = { key, entry }
      }
      return entry
    }
  }
}
