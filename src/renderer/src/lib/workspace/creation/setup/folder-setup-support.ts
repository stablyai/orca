import { useCallback, useEffect, useSyncExternalStore } from 'react'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { WorkspaceHookOwner } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { RuntimeCapability } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import {
  WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY,
  WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'

export type FolderSetupSupport = 'supported' | 'unsupported' | 'pending'

type FolderSetupHost =
  | { kind: 'known'; supported: boolean }
  | { kind: 'runtime'; environmentId: string }

function folderSetupHost(repo: WorkspaceHookOwner | null | undefined): FolderSetupHost {
  if (!repo || !isFolderRepo(repo)) {
    return { kind: 'known', supported: true }
  }
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  // An unserved SSH folder runs no hooks; its files aren't on a host Orca runs scripts on.
  if (host?.kind === 'ssh') {
    return { kind: 'known', supported: false }
  }
  return host?.kind === 'runtime'
    ? { kind: 'runtime', environmentId: host.environmentId }
    : { kind: 'known', supported: true }
}

type FolderSetupObservation = {
  answer: boolean | undefined
  listeners: Set<() => void>
  probe?: Promise<boolean>
}

// Active readers own answers; the runtime compatibility cache handles reuse after they leave.
const capabilityObservations = new Map<string, FolderSetupObservation>()

function probeRuntimeCapability(
  environmentId: string,
  capability: RuntimeCapability = WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY
): Promise<boolean> {
  const observation = capabilityObservations.get(`${capability}:${environmentId}`)
  if (observation?.probe) {
    return observation.probe
  }
  const probe = runtimeEnvironmentSupportsCapability(environmentId, capability)
    .then((supported) => {
      if (
        observation &&
        capabilityObservations.get(`${capability}:${environmentId}`) === observation &&
        observation.answer !== supported
      ) {
        observation.answer = supported
        observation.listeners.forEach((listener) => listener())
      }
      return supported
    })
    .finally(() => {
      if (observation?.probe === probe) {
        observation.probe = undefined
      }
    })
  if (observation) {
    observation.probe = probe
  }
  return probe
}

/** Folder setup runs only on hosts that report it; older hosts would save scripts that never run. Rejects when the host can't answer. */
export function resolveFolderSetupSupported(
  repo: WorkspaceHookOwner | null | undefined,
  capability: RuntimeCapability = WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY
): Promise<boolean> {
  const host = folderSetupHost(repo)
  return host.kind === 'known'
    ? Promise.resolve(host.supported)
    : probeRuntimeCapability(host.environmentId, capability)
}

function clientHookSettingsHost(repo: WorkspaceHookOwner | null | undefined): FolderSetupHost {
  const host = parseExecutionHostId(repo ? getRepoExecutionHostId(repo) : undefined)
  if (host?.kind === 'runtime') {
    return { kind: 'runtime', environmentId: host.environmentId }
  }
  return { kind: 'known', supported: host === null || host.kind === 'local' }
}

export function resolveClientHookSettingsSupported(
  repo: WorkspaceHookOwner | null | undefined
): Promise<boolean> {
  const host = clientHookSettingsHost(repo)
  return host.kind === 'known'
    ? Promise.resolve(host.supported)
    : probeRuntimeCapability(
        host.environmentId,
        WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY
      )
}

/** Whether a create on the repo's host runs this window's own setup script. */
export function useClientHookSettingsSupport(
  repo: WorkspaceHookOwner | null | undefined
): FolderSetupSupport {
  return useRuntimeCapabilitySupport(
    clientHookSettingsHost(repo),
    WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY
  )
}

export function useFolderSetupSupport(
  repo: WorkspaceHookOwner | null | undefined,
  capability: RuntimeCapability = WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY
): FolderSetupSupport {
  const host = folderSetupHost(repo)
  return useRuntimeCapabilitySupport(host, capability)
}

function useRuntimeCapabilitySupport(
  host: FolderSetupHost,
  capability: RuntimeCapability
): FolderSetupSupport {
  const environmentId = host.kind === 'runtime' ? host.environmentId : null
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!environmentId) {
        return () => {}
      }
      let observation = capabilityObservations.get(`${capability}:${environmentId}`)
      if (!observation) {
        observation = { answer: undefined, listeners: new Set() }
        capabilityObservations.set(`${capability}:${environmentId}`, observation)
      }
      observation.listeners.add(listener)
      return () => {
        observation.listeners.delete(listener)
        if (
          observation.listeners.size === 0 &&
          capabilityObservations.get(`${capability}:${environmentId}`) === observation
        ) {
          capabilityObservations.delete(`${capability}:${environmentId}`)
        }
      }
    },
    [environmentId, capability]
  )
  const answer = useSyncExternalStore(subscribe, () =>
    environmentId ? capabilityObservations.get(`${capability}:${environmentId}`)?.answer : undefined
  )
  useEffect(() => {
    // Re-asked on mount so an in-place host upgrade shows; a failure stays pending for Create to retry.
    if (environmentId) {
      probeRuntimeCapability(environmentId, capability).catch(() => {})
    }
  }, [environmentId, capability])
  if (host.kind === 'known') {
    return host.supported ? 'supported' : 'unsupported'
  }
  if (answer === undefined) {
    return 'pending'
  }
  return answer ? 'supported' : 'unsupported'
}
