import { runCoalescedProbe, type CoalescedProbes } from '../../git/remotes/coalesced-probe'
import { codeHostReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import {
  glabHostnameArgs,
  glabProjectExecOptions,
  glabRepoExecOptions
} from '../projects/gitlab-project-ref-resolution'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { encodedProject } from '../projects/project-path-encoding'
import { type ProjectRef, normalizeGitLabHost } from '../projects/project-ref-parser'

export type ForkParent = {
  path: string
  /** Per branch or linked number: true asks the parent first, false keeps the fork's completed review. */
  answered: Map<string, boolean>
}
type ProjectIdentity = { id: number; path: string; sshUrl?: string; parent?: ForkParent }
type CachedIdentity = { value: ProjectIdentity; expiresAt: number; configSignature?: string }
const identities = new Map<string, CachedIdentity>()
const pending: CoalescedProbes<ProjectIdentity> = new Map()

function identityKey(
  repoPath: string,
  project: ProjectRef,
  connectionId: string | null | undefined,
  options: LocalGitExecOptions
): string {
  return [
    normalizeGitLabHost(project.host),
    project.path,
    connectionId ?? '',
    codeHostReadExecutionScope(glabRepoExecOptions(repoPath, connectionId, options))
  ].join('\0')
}

export function forgetReviewProjectIdentity(
  repoPath: string,
  project: ProjectRef,
  connectionId: string | null | undefined,
  options: LocalGitExecOptions
): void {
  const key = identityKey(repoPath, project, connectionId, options)
  identities.delete(key)
  pending.delete(key)
}

/** The parent of a fork read within the last five minutes; never asks GitLab. */
export function peekForkParent(
  repoPath: string,
  project: ProjectRef,
  connectionId: string | null | undefined,
  options: LocalGitExecOptions
): ForkParent | undefined {
  const cached = identities.get(identityKey(repoPath, project, connectionId, options))
  return cached && cached.expiresAt > Date.now() ? cached.value.parent : undefined
}

function parseForkParent(data: object): ForkParent | undefined {
  const parent = 'forked_from_project' in data ? data.forked_from_project : null
  return parent &&
    typeof parent === 'object' &&
    'path_with_namespace' in parent &&
    typeof parent.path_with_namespace === 'string' &&
    parent.path_with_namespace
    ? { path: parent.path_with_namespace, answered: new Map() }
    : undefined
}

export async function readReviewProjectIdentity(
  repoPath: string,
  project: ProjectRef,
  connectionId: string | null | undefined,
  options: LocalGitExecOptions,
  force = false
): Promise<ProjectIdentity> {
  const key = identityKey(repoPath, project, connectionId, options)
  const signature = await readLocalGitConfigSignature({ repoPath, connectionId, ...options })
  const cached = identities.get(key)
  if (!force && cached && cached.expiresAt > Date.now() && cached.configSignature === signature) {
    return cached.value
  }
  return runCoalescedProbe(
    pending,
    key,
    async (ownsKey) => {
      const { stdout } = await glabExecFileAsync(
        [
          'api',
          ...glabHostnameArgs(project, repoPath, connectionId, options),
          `projects/${encodedProject(project.path)}`
        ],
        glabProjectExecOptions(repoPath, project, connectionId, options)
      )
      const data: unknown = JSON.parse(stdout)
      if (
        !data ||
        typeof data !== 'object' ||
        !('id' in data) ||
        typeof data.id !== 'number' ||
        !Number.isSafeInteger(data.id) ||
        data.id <= 0 ||
        !('path_with_namespace' in data) ||
        typeof data.path_with_namespace !== 'string' ||
        !data.path_with_namespace
      ) {
        throw new Error('Invalid GitLab source project identity')
      }
      const value: ProjectIdentity = { id: data.id, path: data.path_with_namespace }
      if ('ssh_url_to_repo' in data && typeof data.ssh_url_to_repo === 'string') {
        value.sshUrl = data.ssh_url_to_repo
      }
      const parent = parseForkParent(data)
      if (parent) {
        value.parent = parent
      }
      if (ownsKey()) {
        identities.set(key, {
          value,
          configSignature: signature,
          expiresAt: Date.now() + 5 * 60_000
        })
        for (const [entryKey, entry] of identities) {
          if (entry.expiresAt <= Date.now()) {
            identities.delete(entryKey)
          }
        }
        while (identities.size > 512) {
          const oldest = identities.keys().next().value
          if (oldest === undefined) {
            break
          }
          identities.delete(oldest)
        }
      }
      return value
    },
    Infinity,
    { userRefresh: force }
  )
}
