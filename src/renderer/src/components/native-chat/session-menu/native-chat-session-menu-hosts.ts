import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type SessionMenuHost = {
  kind: 'local' | 'ssh' | 'runtime'
  /** Null for this computer, which the caller names in the UI language. */
  label: string | null
}

/** Names the chat's own host from its id: a user rename first, then the paired server's or SSH
 *  target's name, then the raw id. A missing or unparsable id is this computer. */
export function sessionMenuHost(
  hostId: ExecutionHostId | null,
  known: {
    runtimeEnvironments: readonly { id: string; name?: string | null }[]
    sshTargetLabels: ReadonlyMap<string, string>
    hostLabelOverrides?: ReadonlyMap<ExecutionHostId, string>
  }
): SessionMenuHost {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind === 'local') {
    return { kind: 'local', label: known.hostLabelOverrides?.get('local') ?? null }
  }
  const override = hostId ? known.hostLabelOverrides?.get(hostId) : undefined
  if (parsed.kind === 'ssh') {
    return {
      kind: 'ssh',
      label: override ?? (known.sshTargetLabels.get(parsed.targetId) || parsed.targetId)
    }
  }
  const environment = known.runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)
  return {
    kind: 'runtime',
    label: override ?? (environment?.name?.trim() || parsed.environmentId)
  }
}
