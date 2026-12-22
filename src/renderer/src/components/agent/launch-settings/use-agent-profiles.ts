import { useEffect, useState } from 'react'
import {
  isAgentProfileName,
  supportsAgentProfiles
} from '../../../../../shared/agent-launch/profiles/agent-profiles'
import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'

const EMPTY_PROFILES: readonly string[] = []

/** Named profiles the launch's host lists for this agent. */
export function useAgentProfiles(entry: AgentPickerEntry, enabled: boolean): readonly string[] {
  const agent = supportsAgentProfiles(entry.agent) ? entry.agent : undefined
  const hostId = entry.draftTarget?.executionHostId
  const worktreeId = entry.draftTarget?.worktreeId
  const repoId = entry.draftTarget?.repoId
  const host = enabled && agent ? parseRoutableExecutionHostId(hostId) : null
  const usable = Boolean(
    agent && host && entry.surfaces.includes('terminal') && (host.kind !== 'ssh' || worktreeId)
  )
  const requestKey = `${agent ?? ''}\u0000${hostId ?? ''}\u0000${worktreeId ?? ''}\u0000${repoId ?? ''}`
  const [state, setState] = useState<{ key: string; profiles: readonly string[] }>({
    key: '',
    profiles: EMPTY_PROFILES
  })
  useEffect(() => {
    if (!usable || !agent) {
      return
    }
    const parsedHost = parseRoutableExecutionHostId(hostId)
    const target = ipcOrRuntimeTargetForHostId(parsedHost?.id)
    if (!parsedHost || !target) {
      return
    }
    const sshHostId = parsedHost.kind === 'ssh' ? parsedHost.id : undefined
    let active = true
    void callRuntimeRpc<{ profiles: string[] }>(
      target,
      'preflight.agentProfiles',
      {
        agent,
        ...(worktreeId
          ? { worktreeId, ...(sshHostId ? { worktreeHostId: sshHostId } : {}) }
          : repoId
            ? { repoId }
            : {})
      },
      { background: true }
    ).then(
      (result) => {
        if (active) {
          setState({
            key: requestKey,
            profiles: (result?.profiles ?? [])
              .filter((name) => isAgentProfileName(agent, name))
              .sort()
          })
        }
      },
      () => {
        // An older host lacks the method; Arguments still accepts --profile.
        if (active) {
          setState({ key: requestKey, profiles: EMPTY_PROFILES })
        }
      }
    )
    return () => {
      active = false
    }
  }, [usable, agent, hostId, worktreeId, repoId, requestKey])
  return usable && state.key === requestKey ? state.profiles : EMPTY_PROFILES
}
