import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  isCaseInsensitiveRuntimeRoot,
  isRuntimePathAbsolute,
  normalizeRelativePath,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import type { Project, ProjectHostSetup, ProjectMember } from '#shared/project/project-types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeRepoList } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { normalizeTypedName, stripWrappingQuotes } from '#shared/text/typed-name-normalization'
import { getPresentNonBlankRepeatedStringFlag } from '../arguments/flags'
import { setupHostId } from '../projects/project-selector'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

type MemberSummary = {
  id: string
  name: string
  kind: ProjectMember['kind']
  relativePath?: string
}

function getMemberRelativePath(member: ProjectMember, setupPath: string): string | undefined {
  const raw =
    member.relativePath ??
    (member.sourcePath ? relativePathInsideRoot(setupPath, member.sourcePath) : null)
  const normalized = raw ? normalizeRelativePath(raw, setupPath).replace(/\/+$/, '') : ''
  return normalized || undefined
}

function summarizeMember(member: ProjectMember, setupPath: string): MemberSummary {
  const relativePath = getMemberRelativePath(member, setupPath)
  return {
    id: member.id,
    name: member.displayName,
    kind: member.kind,
    ...(relativePath ? { relativePath } : {})
  }
}

function formatMemberHint(member: ProjectMember, setupPath: string): string {
  const relativePath = getMemberRelativePath(member, setupPath)
  return relativePath && normalizeTypedName(relativePath) !== normalizeTypedName(member.displayName)
    ? `${member.displayName} (${relativePath}, id: ${member.id})`
    : `${member.displayName} (${member.id})`
}

function matchesMemberNameOrPath(
  member: ProjectMember,
  selector: string,
  setupPath: string
): boolean {
  if (normalizeTypedName(member.displayName) === normalizeTypedName(selector)) {
    return true
  }
  if (isRuntimePathAbsolute(selector)) {
    return Boolean(
      member.sourcePath &&
      normalizeRuntimePathForComparison(member.sourcePath) ===
        normalizeRuntimePathForComparison(selector)
    )
  }
  const relativePath = getMemberRelativePath(member, setupPath)
  if (!relativePath) {
    return false
  }
  const normalizedSelectorPath = normalizeRelativePath(
    selector.replace(/^\.[\\/]+/, ''),
    setupPath
  ).replace(/\/+$/, '')
  const foldCase = isCaseInsensitiveRuntimeRoot(setupPath)
  const pathKey = (path: string) => (foldCase ? path.toLowerCase() : path).normalize('NFC')
  return pathKey(relativePath) === pathKey(normalizedSelectorPath)
}

function resolveSingleMemberSelector(
  rawSelector: string,
  project: Project,
  setup: ProjectHostSetup,
  members: readonly ProjectMember[],
  gitMembers: readonly ProjectMember[],
  flag: '--member' | '--member-branch' = '--member'
): string {
  const selector = stripWrappingQuotes(rawSelector.trim()).trim()
  const explicitId = selector.startsWith('id:')
  const key = explicitId ? selector.slice(3).trim() : selector
  if (!key) {
    throw new RuntimeClientError('invalid_argument', `Missing value for ${flag}`)
  }

  // An explicit member ID is the escape hatch when another repository has the same name.
  const exactMember = explicitId && members.find((member) => member.id === key)
  const matches = exactMember
    ? [exactMember]
    : members.filter(
        (member) =>
          member.id === key ||
          member.repoId === key ||
          (!explicitId && matchesMemberNameOrPath(member, key, setup.path))
      )
  if (matches.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous ${flag} "${selector}" in project "${project.displayName}". Use an explicit member ID.`,
      {
        knownMembers: matches.map((member) => summarizeMember(member, setup.path)),
        nextSteps: matches
          .filter((member) => member.kind === 'git')
          .map(
            (member) =>
              `Use ${flag} id:${member.id}${flag === '--member' ? '' : '=<branch>'} for ${member.displayName}.`
          )
      }
    )
  }
  const match = matches[0]
  if (!match) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unknown ${flag} "${selector}" in project "${project.displayName}". Available Git repositories: ${gitMembers.map((member) => formatMemberHint(member, setup.path)).join(', ')}.`,
      { knownMembers: gitMembers.map((member) => summarizeMember(member, setup.path)) }
    )
  }
  if (match.kind !== 'git') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Member "${match.displayName}" is a shared folder. ${flag} only applies to Git repositories.`
    )
  }
  return match.id
}

async function listProjectsForMemberSelection(client: RuntimeClient): Promise<Project[]> {
  try {
    return (await client.call<{ projects: Project[] }>('project.list')).result.projects
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server does not support Multi-Repo Project member selection yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

export type ProjectGitMembers = {
  selectedGitMemberIds?: string[]
  memberBranches?: Record<string, string>
  setupBranch?: string
}

export async function resolveProjectGitMembers(
  flags: Map<string, string | boolean>,
  client: RuntimeClient,
  setup: ProjectHostSetup
): Promise<ProjectGitMembers> {
  const selectors = getPresentNonBlankRepeatedStringFlag(flags, 'member')
  const branches = getPresentNonBlankRepeatedStringFlag(flags, 'member-branch')
  if (!selectors.length && !branches.length) {
    return {}
  }
  const resolvedHostId = setupHostId(setup)
  if (resolvedHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${branches.length ? '--member-branch' : '--member'} is only supported for local Multi-Repo Project setups (resolved host: ${resolvedHostId}).`
    )
  }
  const projects = await listProjectsForMemberSelection(client)
  const project = projects.find((candidate) => candidate.id === setup.projectId)
  if (!project) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project not found for setup ${setup.id} (${setup.projectId}).`
    )
  }
  const repos = project.members?.some((member) => member.repoId)
    ? (await client.call<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>('repo.list'))
        .result.repos
    : []
  return selectProjectGitMembers(selectors, branches, project, setup, repos)
}

type MemberRepo = Pick<
  RuntimeRepoList['repos'][number],
  'id' | 'path' | 'executionHostId' | 'connectionId'
>

function selectProjectGitMembers(
  selectors: readonly string[],
  branches: readonly string[],
  project: Project,
  setup: ProjectHostSetup,
  repos: readonly MemberRepo[]
): ProjectGitMembers {
  const paths = new Map(
    repos
      .filter((repo) => getRepoExecutionHostId(repo) === setupHostId(setup))
      .map((repo) => [repo.id, repo.path])
  )
  // The host checks out a linked repository's current path, even if its recorded disk path is stale.
  const allMembers = (project.members ?? []).map((member) =>
    member.repoId
      ? { ...member, sourcePath: paths.get(member.repoId), relativePath: undefined }
      : member
  )
  const gitMembers = allMembers.filter((member) => member.kind === 'git')
  const folderAnchor = setup.kind === 'folder' || project.kind === 'folder'
  if (gitMembers.length === 0 || (!folderAnchor && allMembers.length <= 1)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project "${project.displayName}" (${project.id}) does not have selectable Multi-Repo Project repositories for --member.`
    )
  }
  const anchorPath = normalizeRuntimePathForComparison(setup.path)
  const anchor = folderAnchor
    ? undefined
    : (gitMembers.find((member) => member.repoId === setup.repoId) ??
      gitMembers.find(
        (member) =>
          member.sourcePath && normalizeRuntimePathForComparison(member.sourcePath) === anchorPath
      ))
  const orderedGitMembers = anchor
    ? [anchor, ...gitMembers.filter((member) => member !== anchor)]
    : gitMembers
  const resolve = (selector: string) =>
    resolveSingleMemberSelector(selector, project, setup, allMembers, orderedGitMembers)
  const selectedIds = new Set(
    selectors.length ? selectors.map(resolve) : orderedGitMembers.map((member) => member.id)
  )
  if (anchor && !selectedIds.has(anchor.id)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Repository "${anchor.displayName}" (${anchor.id}) is the required Git root of project "${project.displayName}" and must be included when passing --member.`
    )
  }
  const selection: ProjectGitMembers = {}
  const selected = orderedGitMembers.filter((member) => selectedIds.has(member.id))
  if (selectors.length) {
    selection.selectedGitMemberIds = selected.map((member) => member.id)
  }
  if (branches.length) {
    const assigned = new Map<string, string>()
    for (const pair of branches) {
      const separator = pair.indexOf('=')
      const branch = pair.slice(separator + 1)
      if (separator < 1 || !branch || branch.startsWith('-') || branch.trim() !== branch) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Expected --member-branch <member>=<local-branch>.'
        )
      }
      const selector = pair.slice(0, separator)
      const id = resolveSingleMemberSelector(
        selector,
        project,
        setup,
        allMembers,
        orderedGitMembers,
        '--member-branch'
      )
      if (!selectedIds.has(id)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `Repository "${selector}" was not selected with --member.`
        )
      }
      if (assigned.has(id)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `More than one --member-branch for "${selector}".`
        )
      }
      assigned.set(id, branch)
    }
    const missing = selected.find((member) => !assigned.has(member.id))
    if (missing) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Missing --member-branch for ${formatMemberHint(missing, setup.path)}.`
      )
    }
    selection.memberBranches = Object.fromEntries(assigned)
    if (anchor) {
      selection.setupBranch = assigned.get(anchor.id)
    }
  }
  return selection
}
