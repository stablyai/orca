import type { StateCreator } from 'zustand'
import { shallow } from '../../shallow'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '#shared/worktree/host-qualified-identity'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { AppState } from '../../types'
import type { EphemeralVmRuntimeRecord } from '../../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { EphemeralVmHostLifecycle } from '../../../../../shared/execution-host/execution-host-health'
import type { EphemeralVmFailure } from '../../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

/** The lifecycle facts the UI reads; recipe results (pairing codes, keys) never enter the store. */
export type EphemeralVmWorkspaceRuntime = Pick<
  EphemeralVmRuntimeRecord,
  'id' | 'status' | 'runtimeEnvironmentId'
> & {
  workspaceId: string
  /** The local repo the recipe ran from; every VM of that recipe shares it. */
  sourceRepoId?: string
  /** Why the VM is in resume_failed / failed, as persisted on the record. */
  failure?: EphemeralVmFailure
  /** False when the recipe snapshot has no suspend step, so Suspend VM would do nothing. */
  canSuspend: boolean
}

export type EphemeralVmLifecycleSlice = {
  /** Live (not cleaned up) VM runtimes by the workspace they back. */
  ephemeralVmRuntimesByWorkspaceId: Record<string, EphemeralVmWorkspaceRuntime>
  /** Saved recipe titles by host and workspace. Null means unnamed or ambiguous. */
  ephemeralVmWorkspaceNames: ReadonlyMap<HostScopedWorktreeKey, string | null>
  /** Workspaces whose VM resume is in flight; the record only flips when it finishes. */
  wakingEphemeralVmWorkspaceIds: Record<string, true>
  refreshEphemeralVmRuntimes: () => Promise<void>
  setEphemeralVmWorkspaceWaking: (workspaceId: string, waking: boolean) => void
}

const RETIRED_STATUSES = new Set<EphemeralVmRuntimeRecord['status']>(['cleaned', 'cleanup_pending'])

function recordFailure(record: EphemeralVmRuntimeRecord): EphemeralVmFailure | undefined {
  // Provision failures (incl. interrupted creates) use the cleanup error the Settings row shows.
  const [error, errorCode, errorParams] =
    record.status === 'failed'
      ? [record.cleanupLastError, record.cleanupLastErrorCode, record.cleanupLastErrorParams]
      : record.status === 'resume_failed'
        ? [
            record.lifecycleLastError,
            record.lifecycleLastErrorCode,
            record.lifecycleLastErrorParams
          ]
        : [undefined, undefined, undefined]
  if (!error) {
    return undefined
  }
  return { error, ...(errorCode ? { errorCode } : {}), ...(errorParams ? { errorParams } : {}) }
}

export function projectEphemeralVmWorkspaceRuntimes(
  records: readonly EphemeralVmRuntimeRecord[]
): Record<string, EphemeralVmWorkspaceRuntime> {
  const byWorkspaceId: Record<string, EphemeralVmWorkspaceRuntime> = {}
  const provisioned = new Set<string>()
  for (const record of records) {
    if (!record.workspaceId || RETIRED_STATUSES.has(record.status)) {
      continue
    }
    const hasResult = record.recipeResult !== undefined
    // Resume/suspend act on the first (newest) provisioned record; a result-less write-ahead row
    // (provisioning, or a failed/interrupted create) only shows when nothing provisioned exists.
    if (provisioned.has(record.workspaceId) || (byWorkspaceId[record.workspaceId] && !hasResult)) {
      continue
    }
    if (hasResult) {
      provisioned.add(record.workspaceId)
    }
    const failure = recordFailure(record)
    byWorkspaceId[record.workspaceId] = {
      id: record.id,
      workspaceId: record.workspaceId,
      ...(record.repoId ? { sourceRepoId: record.repoId } : {}),
      status: record.status,
      ...(record.runtimeEnvironmentId ? { runtimeEnvironmentId: record.runtimeEnvironmentId } : {}),
      ...(failure ? { failure } : {}),
      // Records without a snapshot resolve the recipe from the repo at suspend time.
      // Main only suspends a VM whose repo it can resolve (findWorkspaceEphemeralVmRuntime).
      canSuspend: Boolean(record.repoId) && (!record.recipe || Boolean(record.recipe.suspend))
    }
  }
  return byWorkspaceId
}

// Different VMs can have the same workspace ID. Use the host before lifecycle rows are deduplicated.
function projectWorkspaceNames(records: readonly EphemeralVmRuntimeRecord[]) {
  const names = new Map<HostScopedWorktreeKey, string | null>()
  for (const { status, workspaceId, workspaceName, runtimeEnvironmentId, sshTargetId } of records) {
    if (!workspaceId || RETIRED_STATUSES.has(status)) {
      continue
    }
    const recordName = (hostId: ExecutionHostId): void => {
      const key = composeWorktreeHostIdentity(hostId, workspaceId)
      names.set(key, names.has(key) ? null : workspaceName?.trim() || null)
    }
    if (runtimeEnvironmentId) {
      recordName(toRuntimeExecutionHostId(runtimeEnvironmentId))
    }
    if (sshTargetId) {
      recordName(toSshExecutionHostId(sshTargetId))
    }
  }
  return names
}

function sameRuntimes(
  a: Record<string, EphemeralVmWorkspaceRuntime>,
  b: Record<string, EphemeralVmWorkspaceRuntime>
): boolean {
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) {
    return false
  }
  return aKeys.every((key) => {
    const left = a[key]
    const right = b[key]
    return (
      right !== undefined &&
      left.id === right.id &&
      left.status === right.status &&
      left.sourceRepoId === right.sourceRepoId &&
      left.runtimeEnvironmentId === right.runtimeEnvironmentId &&
      left.canSuspend === right.canSuspend &&
      left.failure?.error === right.failure?.error &&
      left.failure?.errorCode === right.failure?.errorCode &&
      JSON.stringify(left.failure?.errorParams) === JSON.stringify(right.failure?.errorParams)
    )
  })
}

let refreshSequence = 0
let latestRefresh: Promise<void> = Promise.resolve()

export const createEphemeralVmLifecycleSlice: StateCreator<
  AppState,
  [],
  [],
  EphemeralVmLifecycleSlice
> = (set) => ({
  ephemeralVmRuntimesByWorkspaceId: {},
  ephemeralVmWorkspaceNames: new Map(),
  wakingEphemeralVmWorkspaceIds: {},
  refreshEphemeralVmRuntimes: () => {
    const listRuntimes = window.api?.ephemeralVm?.listRuntimes
    if (!listRuntimes) {
      return Promise.resolve()
    }
    const sequence = ++refreshSequence
    const refresh = (async (): Promise<void> => {
      const records = await listRuntimes()
      // Out-of-order replies must not roll a newer lifecycle status back; a superseded caller
      // settles with the newer read, so it never acts on a store that has not caught up.
      if (sequence !== refreshSequence) {
        return latestRefresh
      }
      const next = projectEphemeralVmWorkspaceRuntimes(records)
      const names = projectWorkspaceNames(records)
      set((state) => {
        const keepRuntimes = sameRuntimes(state.ephemeralVmRuntimesByWorkspaceId, next)
        const keepNames = shallow(state.ephemeralVmWorkspaceNames, names)
        if (keepRuntimes && keepNames) {
          return state
        }
        return {
          ephemeralVmRuntimesByWorkspaceId: keepRuntimes
            ? state.ephemeralVmRuntimesByWorkspaceId
            : next,
          ephemeralVmWorkspaceNames: keepNames ? state.ephemeralVmWorkspaceNames : names
        }
      })
    })()
    latestRefresh = refresh
    return refresh
  },
  setEphemeralVmWorkspaceWaking: (workspaceId, waking) =>
    set((state) => {
      if (Boolean(state.wakingEphemeralVmWorkspaceIds[workspaceId]) === waking) {
        return state
      }
      const next = { ...state.wakingEphemeralVmWorkspaceIds }
      if (waking) {
        next[workspaceId] = true
      } else {
        delete next[workspaceId]
      }
      return { wakingEphemeralVmWorkspaceIds: next }
    })
})

type LifecycleInput = Pick<
  EphemeralVmLifecycleSlice,
  'ephemeralVmRuntimesByWorkspaceId' | 'wakingEphemeralVmWorkspaceIds'
>

type HostLifecycleCache = {
  runtimes: LifecycleInput['ephemeralVmRuntimesByWorkspaceId'] | undefined
  waking: LifecycleInput['wakingEphemeralVmWorkspaceIds'] | undefined
  result: EphemeralVmHostLifecycle[]
}

let hostLifecycleCache: HostLifecycleCache | null = null

/** Stable per input identity so host registries memoize across renders. */
export function selectEphemeralVmHostLifecycles(
  state: Partial<LifecycleInput>
): EphemeralVmHostLifecycle[] {
  const runtimes = state.ephemeralVmRuntimesByWorkspaceId
  const waking = state.wakingEphemeralVmWorkspaceIds
  const cached = hostLifecycleCache
  if (cached && cached.runtimes === runtimes && cached.waking === waking) {
    return cached.result
  }
  const result = Object.values(runtimes ?? {}).flatMap((runtime) =>
    runtime.runtimeEnvironmentId
      ? [
          {
            runtimeEnvironmentId: runtime.runtimeEnvironmentId,
            status: runtime.status,
            waking: Boolean(waking?.[runtime.workspaceId])
          }
        ]
      : []
  )
  hostLifecycleCache = { runtimes, waking, result }
  return result
}

export function selectEphemeralVmWorkspaceRuntime(
  state: Partial<LifecycleInput>,
  workspaceId: string
): EphemeralVmWorkspaceRuntime | null {
  return state.ephemeralVmRuntimesByWorkspaceId?.[workspaceId] ?? null
}

export function selectEphemeralVmWorkspaceWaking(
  state: Partial<LifecycleInput>,
  workspaceId: string
): boolean {
  return state.wakingEphemeralVmWorkspaceIds?.[workspaceId] === true
}
