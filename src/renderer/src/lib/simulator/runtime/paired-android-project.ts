import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { emulatorRuntimeTarget } from './emulator-runtime-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function androidProjectContext(workspace: string) {
  const target = emulatorRuntimeTarget(workspace)
  const repo = findIndexedRepoOwnerForHost(
    useAppStore.getState().repos,
    getRepoIdFromWorktreeId(workspace),
    target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : 'local'
  )
  return { workspace, project: repo?.gitRemoteIdentity?.canonicalKey }
}

const prefix = 'paired-android:'
export function pairedAndroidId(environment: string, device: string) {
  return `${prefix + encodeURIComponent(environment)}/${encodeURIComponent(device)}`
}
export function pairedAndroidRoute(id?: string) {
  if (!id?.startsWith(prefix)) {
    return undefined
  }
  const [host, device] = id.slice(prefix.length).split('/')
  if (!host || !device) {
    throw new Error('Invalid paired Android device selection.')
  }
  return {
    target: { kind: 'environment' as const, environmentId: decodeURIComponent(host) },
    device: decodeURIComponent(device)
  }
}
export function androidCommandRoute(
  worktreeId: string,
  id?: string
): { target: RuntimeClientTarget; params: { device?: string; worktree?: string } } {
  const route = pairedAndroidRoute(id)
  return route
    ? { target: route.target, params: { device: route.device } }
    : { target: emulatorRuntimeTarget(worktreeId), params: { worktree: worktreeId } }
}
