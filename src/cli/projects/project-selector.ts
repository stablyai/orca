import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { foldSearchText } from '#shared/locale-lowercase-index'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

function matchesName(value: string | undefined, selector: string): boolean {
  return value !== undefined && normalizeTypedName(value) === normalizeTypedName(selector)
}

export const foldTypedName = (value: string): string => normalizeTypedName(foldSearchText(value))

function matchesFoldedName(value: string | undefined, selector: string): boolean {
  return value !== undefined && foldTypedName(value) === foldTypedName(selector)
}

function findNamedProjects(projects: readonly Project[], projectSelector: string): Project[] {
  const exact = projects.filter((project) => matchesName(project.displayName, projectSelector))
  if (exact.length > 0) {
    assertProjectNameUnambiguous(exact, projectSelector)
    return exact
  }
  const folded = projects.filter((project) =>
    matchesFoldedName(project.displayName, projectSelector)
  )
  assertProjectNameUnambiguous(folded, projectSelector)
  return folded
}

export function setupHostId(setup: ProjectHostSetup): string {
  return normalizeExecutionHostId(setup.hostId) ?? setup.hostId
}

export async function findProjectSetups(
  client: RuntimeClient,
  setups: readonly ProjectHostSetup[],
  projectSelector: string
): Promise<ProjectHostSetup[]> {
  const byId = setups.filter((candidate) => candidate.projectId === projectSelector)
  if (byId.length > 0) {
    return byId
  }
  const { projects } = (await client.call('project.list')).result
  // An exact id must not fall through to another project whose name equals it.
  if (projects.some((project) => project.id === projectSelector)) {
    return []
  }
  const named = findNamedProjects(projects, projectSelector)
  const matchedId = named[0]?.id
  return matchedId === undefined
    ? []
    : setups.filter((candidate) => candidate.projectId === matchedId)
}

/** An exact id wins; otherwise a name match (throwing if ambiguous); unknown selectors pass through. */
export function resolveProjectId(projects: readonly Project[], projectSelector: string): string {
  if (projects.some((project) => project.id === projectSelector)) {
    return projectSelector
  }
  return findNamedProjects(projects, projectSelector)[0]?.id ?? projectSelector
}

/** Unknown selectors pass through for the server to resolve. */
export async function resolveProjectIdSelector(
  client: RuntimeClient,
  projectSelector: string
): Promise<string> {
  let projects: Project[]
  try {
    projects = (await client.call('project.list')).result.projects
  } catch {
    // Failed name lookup must not prevent a valid id from reaching the server.
    return projectSelector
  }
  return resolveProjectId(projects, projectSelector)
}

function assertProjectNameUnambiguous(named: readonly Project[], projectSelector: string): void {
  if (named.length <= 1) {
    return
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Ambiguous --project ${projectSelector}: ${named.length} projects are named that. Use the project id.`,
    {
      knownProjects: named.map((project) => ({ id: project.id, name: project.displayName })),
      nextSteps: named.map((project) => `Use --project ${project.id} for ${project.displayName}.`)
    }
  )
}
