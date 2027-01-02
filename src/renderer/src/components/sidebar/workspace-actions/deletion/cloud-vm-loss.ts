import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { vmWorkspacesLeft } from '#shared/remote-runtime/ephemeral-vm-store/vm-workspaces-left'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateHostId } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import type { ConfirmedUnsavedDiscards } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { showWorkspaceListChangedToast } from '../../worktree-list/listing/stale-workspace-list-toast'
import { toWorktreeDeleteIdentities } from './worktree-delete-request'

type CloudVmDeleteTarget = Pick<Worktree, 'id' | 'hostId'>
/** Undefined when the VM couldn't answer in time. */
type VmWorkspaceListing = RpcResultByMethod['worktree.list'] | undefined

// Delete, or a skipped question, waits this long for the VM; then the question warns.
const ANSWER_LIMIT_MS = 2_000

export function toCloudVmDeleteTarget(candidate: WorkspaceCleanupCandidate): CloudVmDeleteTarget {
  return { id: candidate.worktreeId, hostId: getWorkspaceCleanupCandidateHostId(candidate) }
}

/** Hosts of the VMs these deletions can destroy: Orca destroys a VM only through the workspace that owns it. */
function cloudVmsAtRisk(
  vms: AppState['destroyableVms'],
  targets: readonly CloudVmDeleteTarget[]
): ExecutionHostId[] {
  const hosts = targets.flatMap(({ id, hostId }) => {
    // Without an Orca server of its own, a VM can never prove itself empty, so Orca keeps it.
    if (!hostId || parseExecutionHostId(hostId)?.kind !== 'runtime') {
      return []
    }
    const ownsVm = vms.some(
      (vm) =>
        vm.workspaceId === id &&
        (!vm.runtimeEnvironmentId || toRuntimeExecutionHostId(vm.runtimeEnvironmentId) === hostId)
    )
    return ownsVm ? [hostId] : []
  })
  return [...new Set(hosts)]
}

async function listVmWorkspaces(hostId: ExecutionHostId): Promise<VmWorkspaceListing> {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return undefined
  }
  return withTimeout<VmWorkspaceListing>(
    callRuntimeRpc(
      { kind: 'environment', environmentId: host.environmentId },
      'worktree.list',
      {},
      { timeoutMs: ANSWER_LIMIT_MS }
    ),
    ANSWER_LIMIT_MS,
    undefined
  )
}

function deletedIdsByHost(targets: readonly CloudVmDeleteTarget[]): Map<string, Set<string>> {
  const byHost = new Map<string, Set<string>>()
  for (const { id, hostId } of targets) {
    if (hostId) {
      byHost.set(hostId, (byHost.get(hostId) ?? new Set()).add(id))
    }
  }
  return byHost
}

/** True unless the VM names a workspace these deletions leave on it. */
function isCloudVmLost(listing: VmWorkspaceListing, deleted: ReadonlySet<string>): boolean {
  return !listing || !vmWorkspacesLeft(listing, deleted)?.length
}

/** For a removal that skips its dialog: asks after all when it takes a cloud VM with it. */
export function runUnlessCloudVmLost(
  targets: readonly CloudVmDeleteTarget[],
  remove: () => void,
  ask: (lostVmHosts: ReadonlySet<ExecutionHostId>) => void
): void {
  const hosts = cloudVmsAtRisk(useAppStore.getState().destroyableVms, targets)
  if (hosts.length === 0) {
    remove()
    return
  }
  const deleted = deletedIdsByHost(targets)
  void Promise.all(
    hosts.map(async (hostId) =>
      isCloudVmLost(await listVmWorkspaces(hostId), deleted.get(hostId) ?? new Set())
        ? [hostId]
        : []
    )
  ).then((lost) => (lost.flat().length > 0 ? ask(new Set(lost.flat())) : remove()))
}

/** Workspaces whose last answered question said that their cloud VM goes. */
const acceptedLosses = new Set<string>()

export function rememberCloudVmAnswer(
  targets: readonly CloudVmDeleteTarget[],
  lost: ReadonlySet<ExecutionHostId>
): void {
  for (const { id, hostId } of targets) {
    const identity = composeWorktreeHostIdentity(hostId, id)
    if (hostId && lost.has(hostId)) {
      acceptedLosses.add(identity)
    } else {
      acceptedLosses.delete(identity)
    }
  }
}

/** For a button that deletes again after a refusal: shows the normal question first when a cloud VM goes that the answered one didn't name. */
export function deleteAgain(
  target: CloudVmDeleteTarget,
  remove: (confirmedDiscards?: ConfirmedUnsavedDiscards) => void
): void {
  if (acceptedLosses.has(composeWorktreeHostIdentity(target.hostId, target.id))) {
    remove()
    return
  }
  runUnlessCloudVmLost([target], remove, (lostVmHosts) => {
    const state = useAppStore.getState()
    const row = getWorktreeOnHostFromState(state, target.id, target.hostId)
    if (!row) {
      showWorkspaceListChangedToast()
      return
    }
    state.clearWorktreeDeleteState(target.id, target.hostId)
    state.openModal('delete-worktree', {
      worktreeId: target.id,
      worktreeDeleteIdentities: toWorktreeDeleteIdentities([row]),
      allowSkipConfirm: false,
      lostVmHosts,
      onConfirm: remove
    })
  })
}

const NOT_ANSWERED: ReadonlyMap<ExecutionHostId, VmWorkspaceListing> = new Map()
const NO_VMS: readonly ExecutionHostId[] = []

type CloudVmAnswers = {
  /** Hosts of the cloud VMs these deletions can take with them. */
  atRisk: readonly ExecutionHostId[]
  /** Those that do go. */
  lost: ReadonlySet<ExecutionHostId>
  /** Until each VM has answered or run out of time, the question says nothing and Delete waits. */
  checking: boolean
}

/** What the cloud VMs say about these deletions, asked anew each time the question opens. */
export function useLostCloudVms(
  targets: readonly CloudVmDeleteTarget[],
  isOpen: boolean,
  {
    owners = targets,
    knownLost
  }: {
    /** The deletions that can take a VM along, when not all can. */
    owners?: readonly CloudVmDeleteTarget[]
    /** VMs asked just before the question opened. */
    knownLost?: ReadonlySet<unknown>
  } = {}
): CloudVmAnswers {
  const vms = useAppStoreKey('destroyableVms')
  const [listings, setListings] = useState(NOT_ANSWERED)
  const atRisk = useMemo(
    () => (isOpen ? cloudVmsAtRisk(vms, owners) : NO_VMS),
    [isOpen, vms, owners]
  )
  const askedKey = atRisk.filter((hostId) => !knownLost?.has(hostId)).join('\n')

  useEffect(() => {
    if (!askedKey) {
      return
    }
    let current = true
    const asked = askedKey.split('\n').flatMap((key) => parseExecutionHostId(key)?.id ?? [])
    // Nothing is said before the last answer, so they are stored together.
    void Promise.all(
      asked.map(async (hostId) => [hostId, await listVmWorkspaces(hostId)] as const)
    ).then((answers) => {
      if (current) {
        setListings(new Map(answers))
      }
    })
    return () => {
      current = false
      setListings(NOT_ANSWERED)
    }
  }, [askedKey])

  return useMemo(() => {
    const deleted = deletedIdsByHost(targets)
    const isKnown = (hostId: ExecutionHostId): boolean => knownLost?.has(hostId) === true
    return {
      atRisk,
      lost: new Set(
        atRisk.filter(
          (hostId) =>
            isKnown(hostId) ||
            (listings.has(hostId) &&
              isCloudVmLost(listings.get(hostId), deleted.get(hostId) ?? new Set()))
        )
      ),
      checking: atRisk.some((hostId) => !isKnown(hostId) && !listings.has(hostId))
    }
  }, [atRisk, knownLost, listings, targets])
}
