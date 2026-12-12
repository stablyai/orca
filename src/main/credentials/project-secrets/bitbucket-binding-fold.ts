import { foldBitbucketSshProjectId } from '../../../shared/project/host-setup/bitbucket-host-fold'
import {
  rekeyProjectSecretBindings,
  type ProjectSecretBindingKey
} from './project-secret-binding-rekey'

// Why: the file is read unvalidated, and a throw while reading it would read it as empty and drop every binding.
function foldProjectId(projectId: unknown): unknown {
  return typeof projectId === 'string' ? foldBitbucketSshProjectId(projectId) : projectId
}

/** Secret bindings saved under a git:ssh.bitbucket.org project follow it to git:bitbucket.org. */
export function foldBitbucketSshBindings<T extends ProjectSecretBindingKey>(bindings: T[]): T[] {
  return rekeyProjectSecretBindings(bindings, foldProjectId)
}

/** Split off what deleting `name` from `projectId` removes. That includes a git:ssh.bitbucket.org
 * binding the deleted one shadowed, which the next read would otherwise promote in its place. */
export function takeBindingWithShadows<T extends ProjectSecretBindingKey>(
  bindings: T[],
  projectId: string,
  name: string
): { removed: T[]; kept: T[]; foldedProjectId: string } {
  const foldedProjectId = foldBitbucketSshProjectId(projectId)
  const removed: T[] = []
  const kept: T[] = []
  for (const entry of bindings) {
    const matches = entry.name === name && foldProjectId(entry.projectId) === foldedProjectId
    ;(matches ? removed : kept).push(entry)
  }
  return { removed, kept, foldedProjectId }
}
