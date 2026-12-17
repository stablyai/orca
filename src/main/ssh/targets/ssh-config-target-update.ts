import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'

export function sshConfigTargetUpdate(
  original: SshTarget | undefined,
  existing: SshTarget,
  candidate: SshTarget
) {
  const nextFields = {
    configHost: candidate.configHost,
    host: candidate.host,
    port: candidate.port,
    username: candidate.username,
    identityFile: candidate.identityFile,
    identityFileNone: candidate.identityFileNone,
    identityAgent: candidate.identityAgent,
    identitiesOnly: candidate.identitiesOnly,
    gssapiAuthentication: candidate.gssapiAuthentication,
    proxyCommand: candidate.proxyCommand,
    jumpHost: candidate.jumpHost
  }
  // Skip unchanged writes/reports; stamp legacy imports as config-managed once.
  const keys = Object.keys(nextFields) as (keyof typeof nextFields)[]
  const isDirty =
    existing.source !== 'ssh-config' || keys.some((key) => existing[key] !== nextFields[key])
  if (!isDirty) {
    return null
  }
  if (
    !original ||
    original.source !== existing.source ||
    keys.some((key) => original[key] !== existing[key])
  ) {
    return 'conflict' as const
  }
  return { ...nextFields, source: 'ssh-config' as const }
}
