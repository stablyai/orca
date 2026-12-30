import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/hosts/connections/runtime-host-connection-state'
import { shallow } from '@/store/shallow'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { workspaceOwnerKeys } from './worktree-runtime-owner-state'
import { getExecutionHostIdForWorktree } from './worktree-runtime-owner'
import { runtimeEnvironmentIdForWorkspaceOwner } from './resolve-owner'
import { worktreeOwnerRowsTokenOf } from './worktree-owner-rows-token'

type OwnerInputs = Pick<AppState, (typeof workspaceOwnerKeys)[number]>
type HostGroup = { ids: string[]; down: boolean }

export const NO_DISCONNECTED_WORKSPACES: ReadonlySet<string> = new Set()

let last: WeakRef<OwnerInputs> | undefined
let version: object = {}

function ownerInputChanged(
  key: keyof OwnerInputs,
  previous: OwnerInputs,
  state: OwnerInputs
): boolean {
  if (previous[key] === state[key]) {
    return false
  }
  return (
    key !== 'worktreesByRepo' ||
    worktreeOwnerRowsTokenOf(selectWorktreesByRepo(previous)) !==
      worktreeOwnerRowsTokenOf(selectWorktreesByRepo(state))
  )
}

// Share the input check across bot lists without keeping a historical store root alive.
function ownerVersion(state: OwnerInputs): object {
  const prior = last?.deref()
  if (prior === state) {
    return version
  }
  if (!prior || workspaceOwnerKeys.some((key) => ownerInputChanged(key, prior, state))) {
    version = {}
  }
  last = new WeakRef(state)
  return version
}

/** An SSH workspace a paired server proxies runs on `ssh:`, yet still goes down with that server. */
function runtimeOwnerEnvironmentIdOf(state: OwnerInputs, worktreeId: string): string | null {
  const host = parseExecutionHostId(getExecutionHostIdForWorktree(state, worktreeId))
  if (host?.kind === 'runtime') {
    return host.environmentId
  }
  if (host?.kind !== 'ssh') {
    return null
  }
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, {
    workspaceId: worktreeId,
    hostId: host.id
  })
  return owner.kind === 'resolved' ? owner.environmentId : null
}

function groupRuntimeWorkspaces(state: OwnerInputs, ids: readonly string[]) {
  const groups = new Map<string, HostGroup>()
  for (const id of ids) {
    const environmentId = runtimeOwnerEnvironmentIdOf(state, id)
    if (!environmentId) {
      continue
    }
    const group = groups.get(environmentId)
    if (group) {
      group.ids.push(id)
    } else {
      groups.set(environmentId, { ids: [id], down: false })
    }
  }
  return groups
}

export function createDisconnectedWorkspacesSelector(ids: readonly string[]) {
  let owners: object | undefined
  let groups: Map<string, HostGroup>
  let disconnected = NO_DISCONNECTED_WORKSPACES
  return (state: OwnerInputs, statuses: RuntimeStatuses): ReadonlySet<string> => {
    const token = ownerVersion(state)
    let changed = owners !== token
    if (changed) {
      groups = groupRuntimeWorkspaces(state, ids)
      owners = token
    }
    // A teammate's connection can change outside the store. Check once per host on every read.
    for (const [id, group] of groups) {
      const down = isDisconnectedRuntimeHostState(
        runtimeHostConnectionStateForEntry(runtimeHostStatusEntry(statuses, id))
      )
      if (group.down !== down) {
        group.down = down
        changed = true
      }
    }
    if (changed) {
      const next = new Set<string>()
      for (const group of groups.values()) {
        if (group.down) {
          for (const id of group.ids) {
            next.add(id)
          }
        }
      }
      if (!shallow(disconnected, next)) {
        disconnected = next.size ? next : NO_DISCONNECTED_WORKSPACES
      }
    }
    return disconnected
  }
}
