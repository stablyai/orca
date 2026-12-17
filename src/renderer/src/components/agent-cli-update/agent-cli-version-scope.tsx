import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { AgentCliInstalledVersion, ManagedChatRuntimeVersionPill } from './AgentCliInstalledVersion'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { AGENT_CLI_VERSIONS_RUNTIME_CAPABILITY } from '../../../../shared/agent-launch/installation/agent-cli-update'
import { lastVerifiedRuntimeStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import type { LocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import {
  agentCliVersionScopeKey,
  decodeAgentCliVersionWsl,
  encodeAgentCliVersionWsl,
  type AgentCliVersionWsl
} from '@/store/slices/runtime-host-updates/agent-cli-versions'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Where a Settings list's CLI versions are read; `wsl` set means the CLIs live in that distro. */
export type AgentCliVersionScope = { target: RuntimeClientTarget; wsl: AgentCliVersionWsl }

/** The WSL distro a local agent list is detected in, or null when it is the host's own. */
export function localAgentVersionWsl(context: LocalPreflightContext): { distro?: string } | null {
  const runtime = context?.projectRuntime
  if (runtime) {
    return runtime.status === 'resolved' && runtime.runtime.kind === 'wsl'
      ? { distro: runtime.runtime.distro }
      : null
  }
  const distro = context?.wslDistro?.trim()
  return distro ? { distro } : context?.wslDefault ? {} : null
}

/** The host a Settings list belongs to; null for direct SSH hosts, which Orca never probes. */
function useHostTarget(target: AgentDetectionTarget): RuntimeClientTarget | null {
  const isSsh = target.kind === 'ssh'
  const environmentId = target.kind === 'runtime' ? target.environmentId : null
  return useMemo(
    (): RuntimeClientTarget | null =>
      isSsh
        ? null
        : environmentId !== null
          ? { kind: 'environment', environmentId }
          : { kind: 'local' },
    [isSsh, environmentId]
  )
}

/** The list's version scope; none for SSH hosts or hosts that predate version reads. */
export function useAgentCliVersionScope(target: AgentDetectionTarget): AgentCliVersionScope | null {
  const localWorktreeId = target.kind === 'local' ? target.worktreeId : undefined
  // A string, so the selector stays stable across renders.
  const localWsl = useAppStoreFields(
    [
      'activeRepoId',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'projects',
      'repos',
      'settings',
      'worktreesByRepo',
      'folderWorkspaces',
      'projectGroups'
    ],
    (state) =>
      target.kind === 'local'
        ? encodeAgentCliVersionWsl(
            localAgentVersionWsl(
              getLocalAgentPreflightContext(
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useAppStoreFields passes live AppState and subscribes to every key getLocalAgentPreflightContext reads
                state as AppState,
                undefined,
                undefined,
                localWorktreeId
              )
            )
          )
        : ''
  )
  const host = useHostTarget(target)
  const hostAnswers = useRuntimeHostStatusViewSelector(
    host?.kind === 'environment' ? host.environmentId : null,
    (entry) =>
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
        AGENT_CLI_VERSIONS_RUNTIME_CAPABILITY
      ) === true
  )
  return useMemo((): AgentCliVersionScope | null => {
    if (!host || (host.kind === 'environment' && !hostAnswers)) {
      return null
    }
    return {
      target: host,
      wsl: host.kind === 'local' ? (decodeAgentCliVersionWsl(localWsl) ?? null) : undefined
    }
  }, [host, hostAnswers, localWsl])
}

/** Reads detected CLIs' versions; a changed Command or Refresh reads afresh and hides the old pill meanwhile. */
export function useAgentCliVersions(
  target: AgentDetectionTarget,
  detected: readonly string[],
  settings: { agentCmdOverrides?: Partial<Record<string, string>> }
): {
  reread: (agents: readonly string[]) => void
  pill: (agent: TuiAgent, cliDetected: boolean) => React.ReactNode
} {
  const scope = useAgentCliVersionScope(target)
  const agentsKey = [...new Set(detected)].filter(Boolean).sort().join(' ')
  const overrides = settings.agentCmdOverrides
  const lastOverrides = useRef(overrides)
  // Agents whose Command changed, kept until a read of the new program; detection may still be re-listing them.
  const staleCommands = useRef(new Set<string>())
  const lastRead = useRef('')
  useEffect(() => {
    const before = lastOverrides.current ?? {}
    lastOverrides.current = overrides
    const now = overrides ?? {}
    for (const agent of new Set([...Object.keys(before), ...Object.keys(now)])) {
      if ((before[agent] ?? '') !== (now[agent] ?? '')) {
        staleCommands.current.add(agent)
      }
    }
    if (!scope || !agentsKey) {
      return
    }
    const agents = agentsKey.split(' ')
    const changed = agents.filter((agent) => staleCommands.current.has(agent))
    changed.forEach((agent) => staleCommands.current.delete(agent))
    const rest = agents.filter((agent) => !changed.includes(agent))
    if (changed.length > 0) {
      void appStoreActions.readAgentCliVersions({
        ...scope,
        agents: changed,
        fresh: true,
        clear: true
      })
    }
    const readKey = `${agentCliVersionScopeKey(scope.target, scope.wsl)}\u0000${agentsKey}`
    if (rest.length > 0 && readKey !== lastRead.current) {
      void appStoreActions.readAgentCliVersions({ ...scope, agents: rest })
    }
    lastRead.current = readKey
  }, [scope, agentsKey, overrides])
  const reread = useCallback(
    (listed: readonly string[]) => {
      if (scope && listed.length > 0) {
        void appStoreActions.readAgentCliVersions({
          ...scope,
          agents: listed,
          fresh: true,
          clear: true
        })
      }
    },
    [scope]
  )
  // Orca's chat runtime lives on the host itself, WSL or not.
  const host = useHostTarget(target)
  const pill = (agent: TuiAgent, cliDetected: boolean): React.ReactNode =>
    cliDetected
      ? scope && <AgentCliInstalledVersion scope={scope} agent={agent} />
      : host && <ManagedChatRuntimeVersionPill target={host} agent={agent} />
  return { reread, pill }
}
