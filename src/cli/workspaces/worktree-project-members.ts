import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  normalizeRelativePath,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import type { Project, ProjectHostSetup, ProjectMember } from '../../shared/project/project-types'
import { normalizeTypedName, stripWrappingQuotes } from '../../shared/text/typed-name-normalization'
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
  return normalizeTypedName(relativePath) === normalizeTypedName(normalizedSelectorPath)
}

function assertGitMember(member: ProjectMember): ProjectMember {
  if (member.kind !== 'git') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Member "${member.displayName}" (${member.id}) is a shared folder, not a Git repository. --member only selects Git repositories.`
    )
  }
  return member
}

function resolveSingleMemberSelector(
  rawSelector: string,
  project: Project,
  setup: ProjectHostSetup,
  allMembers: readonly ProjectMember[],
  orderedGitMembers: readonly ProjectMember[]
): string {
  const selector = stripWrappingQuotes(rawSelector.trim()).trim()
  if (!selector) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --member')
  }
  if (selector.startsWith('id:')) {
    const targetId = selector.slice(3).trim()
    if (!targetId) {
      throw new RuntimeClientError('invalid_argument', 'Missing value for --member')
    }
    const byExplicitId =
      allMembers.find((member) => member.id === targetId) ??
      allMembers.find((member) => member.repoId === targetId)
    if (!byExplicitId) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown --member "${selector}" in project "${project.displayName}". Available Git repositories: ${orderedGitMembers.map((member) => formatMemberHint(member, setup.path)).join(', ')}.`,
        { knownMembers: orderedGitMembers.map((member) => summarizeMember(member, setup.path)) }
      )
    }
    return assertGitMember(byExplicitId).id
  }

  const byMemberId = allMembers.find((member) => member.id === selector)
  if (byMemberId) {
    return assertGitMember(byMemberId).id
  }

  const gitMatches = orderedGitMembers.filter((member) =>
    matchesMemberNameOrPath(member, selector, setup.path)
  )
  if (gitMatches.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous --member ${selector}: ${gitMatches.length} repositories match in project "${project.displayName}". Disambiguate by member id or relative path.`,
      {
        knownMembers: gitMatches.map((member) => summarizeMember(member, setup.path)),
        nextSteps: gitMatches.map((member) => {
          const relativePath = getMemberRelativePath(member, setup.path)
          const hint = relativePath ? ` (or --member ${relativePath})` : ''
          return `Use --member ${member.id}${hint} for ${member.displayName}.`
        })
      }
    )
  }
  if (gitMatches.length === 1) {
    return gitMatches[0].id
  }

  const byRepoId = allMembers.filter((member) => member.repoId === selector)
  if (byRepoId.length === 1) {
    return assertGitMember(byRepoId[0]).id
  }

  const folderMatch = allMembers.find(
    (member) => member.kind !== 'git' && matchesMemberNameOrPath(member, selector, setup.path)
  )
  if (folderMatch) {
    assertGitMember(folderMatch)
  }

  throw new RuntimeClientError(
    'invalid_argument',
    `Unknown --member "${selector}" in project "${project.displayName}". Available Git repositories: ${orderedGitMembers.map((member) => formatMemberHint(member, setup.path)).join(', ')}.`,
    { knownMembers: orderedGitMembers.map((member) => summarizeMember(member, setup.path)) }
  )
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

export async function resolveSelectedProjectGitMemberIds(
  flags: Map<string, string | boolean>,
  client: RuntimeClient,
  setup: ProjectHostSetup
): Promise<string[] | undefined> {
  const selectors = getPresentNonBlankRepeatedStringFlag(flags, 'member')
  if (selectors.length === 0) {
    return undefined
  }
  const resolvedHostId = setupHostId(setup)
  if (resolvedHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--member is only supported for local Multi-Repo Project setups (resolved host: ${resolvedHostId}).`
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
  const allMembers = project.members ?? []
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
  const selectedIds = new Set(
    selectors.map((selector) =>
      resolveSingleMemberSelector(selector, project, setup, allMembers, orderedGitMembers)
    )
  )
  if (anchor && !selectedIds.has(anchor.id)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Repository "${anchor.displayName}" (${anchor.id}) is the required Git root of project "${project.displayName}" and must be included when passing --member.`
    )
  }
  return orderedGitMembers.filter((member) => selectedIds.has(member.id)).map((member) => member.id)
}
