import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  hasEmbeddedUrlScheme,
  normalizeGitRemoteUrl
} from '#shared/git/remotes/git-remote-identity'
import { isRepoHidden } from '#shared/project/catalog/hidden-projects'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_PROJECT_LIST_LIMIT
} from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import type { PluginHostResult } from '#shared/plugins/workers/plugin-host-api'

const storedGitRemoteIdentity = lazyZodSchema(() =>
  z
    .union([
      z.object({
        canonicalKey: z.string(),
        remoteName: z.string(),
        remoteUrl: z.string()
      }),
      z.null()
    ])
    .optional()
    .catch(undefined)
)

export const pluginProjectListAnswer = lazyZodSchema(() =>
  z.object({
    repos: z.array(
      z.object({
        id: z.string(),
        kind: z.string().optional(),
        displayName: z.string().optional(),
        executionHostId: z.string().nullable().optional(),
        connectionId: z.string().nullable().optional(),
        path: z.string(),
        hiddenAt: z.number().optional().catch(undefined),
        gitRemoteIdentity: storedGitRemoteIdentity
      })
    )
  })
)

export type PluginProjectRow = PluginHostResult<'project.list'>['projects'][number]

const LABEL_MAX = 512

function publicGitRemoteIdentity(
  identity: z.output<typeof storedGitRemoteIdentity>
): PluginProjectRow['gitRemoteIdentity'] | undefined {
  if (identity === undefined || identity === null) {
    return identity
  }
  // Derive from the raw URL instead of trusting a persisted key. URL parsing drops HTTPS
  // credentials and SSH usernames; the raw URL itself never crosses the plugin boundary.
  const canonicalKey = normalizeGitRemoteUrl(identity.remoteUrl)
  return canonicalKey &&
    !hasEmbeddedUrlScheme(canonicalKey) &&
    canonicalKey.length <= PLUGIN_HOST_ID_MAX_LENGTH
    ? { canonicalKey }
    : null
}

export function fitsPluginProjectBounds(project: PluginProjectRow): boolean {
  return (
    [project.id, project.path, project.hostId ?? ''].every(
      (value) => value.length <= PLUGIN_HOST_ID_MAX_LENGTH
    ) && (project.gitRemoteIdentity?.canonicalKey.length ?? 0) <= PLUGIN_HOST_ID_MAX_LENGTH
  )
}

export function projectPluginProjects(
  answer: unknown,
  hostIdOverride?: string
): { projects: PluginProjectRow[]; truncated: boolean } {
  const { repos } = pluginProjectListAnswer.parse(answer)
  const candidates = repos.slice(0, PLUGIN_PROJECT_LIST_LIMIT).map((repo) => {
    const gitRemoteIdentity =
      repo.kind === 'folder' ? undefined : publicGitRemoteIdentity(repo.gitRemoteIdentity)
    return {
      id: repo.id,
      name: (repo.displayName ?? '').slice(0, LABEL_MAX),
      kind: repo.kind === 'folder' ? ('folder' as const) : ('git' as const),
      hostId: hostIdOverride ?? getRepoExecutionHostId(repo),
      path: repo.path,
      hidden: isRepoHidden(repo),
      ...(gitRemoteIdentity === undefined ? {} : { gitRemoteIdentity })
    }
  })
  const projects = candidates.filter(
    (project) => project.id.length > 0 && fitsPluginProjectBounds(project)
  )
  return {
    projects,
    truncated: repos.length > PLUGIN_PROJECT_LIST_LIMIT || projects.length < candidates.length
  }
}
