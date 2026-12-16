import { useEffect, useRef } from 'react'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { agentCliVersionScopeKey } from '@/store/slices/runtime-host-updates/agent-cli-versions'
import { useManagedRuntimeInstall } from '@/runtime/hosts/installation/use-managed-runtime-install'
import { useAgentCliUpdate } from './use-agent-cli-update'
import { AgentCliVersionPill, agentCliVersionPillView } from './AgentCliVersionPill'
import type { AgentCliVersionScope } from './agent-cli-version-scope'

/** A row with no CLI detected: the version of Orca's own chat runtime on the host, when it serves the agent. */
export function ManagedChatRuntimeVersionPill({
  target,
  agent
}: {
  target: RuntimeClientTarget
  agent: TuiAgent
}): React.JSX.Element | null {
  const runtime = useManagedRuntimeInstall(target, agent, true)
  const state =
    runtime.kind === 'active' && runtime.snapshot.kind === 'known' ? runtime.snapshot.state : null
  const view = agentCliVersionPillView({
    cliVersion: null,
    managedVersion: state?.source === 'managed' ? state.installedVersion : null
  })
  return view ? <AgentCliVersionPill {...view} /> : null
}

/** A detected agent's version pill; nothing until the host answers, or when its own CLI gave no version. */
export function AgentCliInstalledVersion({
  scope,
  agent
}: {
  scope: AgentCliVersionScope
  agent: TuiAgent
}): React.JSX.Element | null {
  const read = useAppStoreEntry(
    'agentCliVersions',
    agentCliVersionScopeKey(scope.target, scope.wsl),
    (entries) => entries?.[agent]
  )
  // Updates are checked on a host's own CLIs, never inside a WSL distro.
  const updateTarget: RuntimeClientTarget | null = scope.wsl ? null : scope.target
  const { update, run } = useAgentCliUpdate(updateTarget, agent)
  const phase = run?.phase
  const lastPhase = useRef(phase)
  useEffect(() => {
    const was = lastPhase.current
    lastPhase.current = phase
    // A finished in-app update reads the new version at once.
    if ((was === 'running' || was === 'queued') && phase !== 'running' && phase !== 'queued') {
      void appStoreActions.readAgentCliVersions({
        ...scope,
        agents: [agent],
        fresh: true,
        clear: true
      })
    }
  }, [agent, phase, scope])
  // Detected through Orca's own copy alone: no CLI of the user's to read, so the chat runtime speaks.
  if (read?.cliFound === false) {
    return <ManagedChatRuntimeVersionPill target={scope.target} agent={agent} />
  }
  const view = agentCliVersionPillView({ cliVersion: read?.version, update })
  return view ? <AgentCliVersionPill {...view} /> : null
}
