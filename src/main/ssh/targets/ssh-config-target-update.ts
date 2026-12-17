import type { Store } from '../../persistence/loading-store/store'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'

function configFields(candidate: SshTarget) {
  return {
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
}

function changesSshConfigFields(target: SshTarget, updates: Partial<SshTarget>): boolean {
  const fields = configFields(target)
  return (
    ('source' in updates && updates.source !== target.source) ||
    (Object.keys(fields) as (keyof typeof fields)[]).some(
      (key) => key in updates && updates[key] !== fields[key]
    )
  )
}

export function sshConfigTargetUpdate(
  original: SshTarget | undefined,
  existing: SshTarget,
  candidate: SshTarget
) {
  const nextFields = configFields(candidate)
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

// Remember direct edits while queued, without mistaking earlier imports for user edits.
const waiting = new WeakMap<Store, Set<Map<string, SshTarget | undefined>>>()

export function trackQueuedSshEdits(store: Store) {
  const requests = waiting.get(store) ?? new Set<Map<string, SshTarget | undefined>>()
  waiting.set(store, requests)
  const originals = new Map<string, SshTarget | undefined>()
  requests.add(originals)
  return (targets: SshTarget[]): Map<string, SshTarget> => {
    requests.delete(originals)
    const baseline = new Map<string, SshTarget>()
    for (const target of targets) {
      const before = originals.has(target.id) ? originals.get(target.id) : target
      if (before) {
        baseline.set(target.id, { ...before })
      }
    }
    return baseline
  }
}

export function rememberSshEdit(
  store: Store,
  id: string,
  previous?: SshTarget,
  updates?: Partial<SshTarget>
): void {
  if (updates && (!previous || !changesSshConfigFields(previous, updates))) {
    return
  }
  for (const originals of waiting.get(store) ?? []) {
    if (!originals.has(id)) {
      originals.set(id, previous && { ...previous })
    }
  }
}
