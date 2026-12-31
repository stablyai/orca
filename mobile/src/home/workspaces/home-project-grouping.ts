import * as z from 'zod'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from '#shared/project/host-setup/project-host-setup-projection'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectSectionModel,
  type ProjectSectionProject,
  type ProjectSectionSetup
} from '#shared/sidebar-list/sections/project-section-grouping'
import type { HostRepoCatalog } from '../../host-screen/catalog/host-list-queries'

export function homeRepoKey(computer: string, repoId: string): string {
  return JSON.stringify([computer, repoId])
}

// repo.list keeps these fields opaque. Never infer a project from its icon, name or path.
const slugPart = z
  .string()
  .trim()
  .regex(/^[^/\s]+$/u)
const identityFields = z.object({
  upstream: z.object({ owner: slugPart, repo: slugPart, host: slugPart.optional() }).nullish(),
  gitRemoteIdentity: z
    .object({ canonicalKey: z.string(), remoteName: z.string(), remoteUrl: z.string() })
    .nullish(),
  linkedFolderProjectId: z.string().nullish(),
  projectHostSetupMethod: z
    .enum(['legacy-repo', 'imported-existing-folder', 'cloned', 'provisioned'])
    .optional()
})

type Catalogs = Readonly<Record<string, { catalog: HostRepoCatalog['catalog'] | null }>>

function catalogGrouping(catalog: HostRepoCatalog['catalog']): ProjectSectionModel {
  const projects = new Map<string, ProjectSectionProject>()
  const projectHostSetups: ProjectSectionSetup[] = []
  const links = new Set(catalog.map((repo) => repo.linkedFolderProjectId))
  for (const repo of catalog) {
    const fields = identityFields.safeParse(repo)
    if (!fields.success) {
      continue
    }
    const projectId = getProjectIdentityKey({
      id: repo.id,
      ...fields.data,
      linkedFolderProjectId: fields.data.linkedFolderProjectId ?? undefined
    })
    if (isRepoKeyedProjectId(projectId) && !links.has(projectId)) {
      continue
    }
    if (!projects.has(projectId)) {
      projects.set(projectId, { id: projectId, displayName: repo.displayName })
    }
    projectHostSetups.push({
      id: repo.id,
      repoId: repo.id,
      projectId,
      hostId: getRepoExecutionHostId(repo),
      connectionId: repo.connectionId,
      path: repo.path ?? '',
      displayName: repo.displayName,
      kind: repo.kind === 'folder' ? 'folder' : 'git',
      setupMethod: fields.data.projectHostSetupMethod ?? 'legacy-repo'
    })
  }
  return { projects: [...projects.values()], projectHostSetups }
}

export function homeProjectGrouping(
  catalogs: Catalogs,
  served: Readonly<Record<string, ProjectSectionModel | null>>
): ProjectSectionModel | null {
  const projects = new Map<string, ProjectSectionProject>()
  const projectHostSetups: ProjectSectionSetup[] = []
  for (const [computer, { catalog }] of Object.entries(catalogs)) {
    const model = served[computer] ?? catalogGrouping(catalog ?? [])
    const index = buildProjectGroupingIndex(model)
    if (!index) {
      continue
    }
    const repos = index.setupByRepoId
    const ambiguous = new Set<string>()
    for (const setup of index.setups) {
      if (index.setupByRepoId.get(setup.repoId)?.projectId !== setup.projectId) {
        ambiguous.add(setup.repoId)
      }
    }
    // Resolve clone splits and any overrides before changing checkout keys or combining local hosts.
    for (const [id, setup] of index.setupByRepoId) {
      if (ambiguous.has(id)) {
        continue
      }
      const section = getProjectGroupingForRepo(id, repos, index)
      if (!section.projectId || section.key !== `project:${section.projectId}`) {
        continue
      }
      const portable = /^(github|git):\S+$/u.test(section.projectId)
      const projectId = portable ? section.projectId : homeRepoKey(computer, section.projectId)
      if (!projects.has(projectId)) {
        projects.set(projectId, { id: projectId, displayName: section.label })
      }
      projectHostSetups.push({
        ...setup,
        id: homeRepoKey(computer, setup.id),
        repoId: homeRepoKey(computer, id),
        projectId
      })
    }
  }
  // Membership is already resolved per computer; don't count different computers as local clones.
  return projectHostSetups.length
    ? {
        projects: [...projects.values()],
        projectHostSetups,
        groupingSettings: { mode: 'repository' }
      }
    : null
}

/** Only the label lookup needs distinct host namespaces; never route a request to this id. */
export function homeLabelHost(
  computer: string,
  repo: Parameters<typeof getRepoExecutionHostId>[0]
) {
  return toRuntimeExecutionHostId(homeRepoKey(computer, getRepoExecutionHostId(repo)))
}
