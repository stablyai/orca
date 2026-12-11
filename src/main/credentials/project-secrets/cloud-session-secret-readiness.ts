// On an Orca Cloud workspace's orcad, a project's secrets come from Orca Cloud (the session env the
// control plane writes and every spawn overlays), never from this host's binding store, which is empty
// there. Without this, every declared name read "missing" on a Cloud host though its value is set.
// Names only: values stay in the session env overlay and are never read or copied here.
import type { ProjectSecretCheckEntry } from '../../../shared/project/secrets/project-secret-types'
import { isCloudWorkspaceOrcad, readSessionEnvNames } from '../../runtime/secrets/session-env-names'

type Readiness = { ready: boolean; entries: ProjectSecretCheckEntry[] }

/** A missing binding whose name the session env holds is provided by the host's environment. */
export function withCloudSessionNames<T extends Readiness>(
  result: T,
  sessionNames: ReadonlySet<string>
): T {
  if (sessionNames.size === 0) {
    return result
  }
  const entries = result.entries.map((entry): ProjectSecretCheckEntry => {
    if (entry.status !== 'missing-binding' || !sessionNames.has(entry.name)) {
      return entry
    }
    return {
      name: entry.name,
      required: entry.required,
      status: 'resolved',
      providerKind: 'host-env'
    }
  })
  const ready = entries.every((entry) => entry.status === 'resolved' || !entry.required)
  return { ...result, ready, entries }
}

/** The Cloud session env's names on a Cloud workspace's orcad; empty anywhere else. */
export async function cloudSessionSecretNames(
  env: NodeJS.ProcessEnv = process.env
): Promise<ReadonlySet<string>> {
  return isCloudWorkspaceOrcad(env) ? readSessionEnvNames() : new Set()
}
