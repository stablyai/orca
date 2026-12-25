import { makeRepo, makeWorktree } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '@/store/index'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { RuntimeHostStatusSnapshot } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshConnectionStatus } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
export function environment(id: string, pairedDeviceId?: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: id,
    pairedDeviceId,
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: id
  }
}
export function status(id: string): RuntimeStatus {
  const response = createCompatibleRuntimeStatusResponse(id)
  if (!response.ok) {
    throw new Error('Expected compatible status')
  }
  return response.result
}
export function publish(
  id: string,
  sequence: number,
  patch: Partial<RuntimeHostStatusSnapshot> = {}
) {
  useAppStore.getState().applyRuntimeHostStatusSnapshot({
    environmentId: id,
    pairingRevision: 1,
    sequence,
    checkedAt: sequence,
    status: status(id),
    verification: 'verified',
    transport: 'ready',
    ...patch
  })
}
export function ssh(status: SshConnectionStatus, targetId = 'target') {
  return { targetId, status, error: null, reconnectAttempt: 0 }
}

export const repo = { ...makeRepo(), executionHostId: 'runtime:A' as const, connectionId: 'target' }
export const repoMap = new Map<string, Repo>([[repo.id, repo]])
export const worktree = makeWorktree('workspace', 'Workspace', {
  runtimeOwnerEnvironmentId: 'A',
  creatorProvenance: { kind: 'paired-device', deviceId: 'mine' }
})
