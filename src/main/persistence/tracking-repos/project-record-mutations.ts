import crypto from 'node:crypto'
import type {
  Project,
  ProjectCreateArgs,
  ProjectHostSetup,
  ProjectUpdateArgs
} from '../../../shared/project/project-types'
import { normalizeProjectRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import { normalizeProjectTags } from '../../../shared/project/project-tags'

export type ProjectRecordState = {
  projects: Project[]
  projectHostSetups: ProjectHostSetup[]
}

export function buildStandaloneProjectRecord(
  existingProjects: readonly Project[],
  args: ProjectCreateArgs,
  now: number = Date.now()
): Project {
  const displayName = args.displayName.trim()
  if (!displayName) {
    throw new Error('Project displayName is required')
  }
  const id = args.id?.trim() || `proj_${crypto.randomUUID()}`
  if (existingProjects.some((entry) => entry.id === id)) {
    throw new Error(`Project already exists: ${id}`)
  }
  const shortCode = args.shortCode?.trim().toUpperCase() || undefined
  const members = args.members ? [...args.members] : undefined
  const sourceRepoIds = [
    ...new Set(
      (members ?? [])
        .map((member) => member.repoId?.trim())
        .filter((repoId): repoId is string => Boolean(repoId))
    )
  ]
  return {
    id,
    displayName,
    badgeColor: args.badgeColor?.trim() || '#64748b',
    ...(args.repoIcon !== undefined ? { repoIcon: args.repoIcon } : {}),
    ...(shortCode ? { shortCode } : {}),
    isStandalone: true,
    ...(members !== undefined ? { members } : {}),
    ...(args.config !== undefined ? { config: args.config } : {}),
    configUpdatedAt: now,
    sourceRepoIds,
    createdAt: now,
    updatedAt: now
  }
}

export function applyProjectRecordUpdates(
  project: Project,
  updates: ProjectUpdateArgs['updates'],
  bumpLocalWorktreeScanGeneration: (repoId: string) => void,
  now: number = Date.now()
): void {
  let touchedPortableConfig = false
  if ('displayName' in updates && typeof updates.displayName === 'string') {
    const trimmed = updates.displayName.trim()
    if (trimmed) {
      project.displayName = trimmed
      touchedPortableConfig = true
    }
  }
  if ('badgeColor' in updates && typeof updates.badgeColor === 'string') {
    const trimmed = updates.badgeColor.trim()
    if (trimmed) {
      project.badgeColor = trimmed
      touchedPortableConfig = true
    }
  }
  if ('repoIcon' in updates) {
    if (updates.repoIcon === undefined) {
      delete project.repoIcon
    } else {
      project.repoIcon = updates.repoIcon
    }
    touchedPortableConfig = true
  }
  if ('shortCode' in updates) {
    const normalized = updates.shortCode?.trim().toUpperCase()
    if (!normalized) {
      delete project.shortCode
    } else {
      project.shortCode = normalized
    }
    touchedPortableConfig = true
  }
  if ('members' in updates) {
    if (updates.members === undefined) {
      delete project.members
    } else {
      project.members = [...updates.members]
    }
    touchedPortableConfig = true
  }
  if ('config' in updates) {
    if (updates.config === undefined) {
      delete project.config
    } else {
      project.config = updates.config
    }
    touchedPortableConfig = true
  }
  if ('tags' in updates) {
    // Why: tags keep their own timestamp, so a tags-only edit must not make this row's older config look newer.
    const previousTagsAt = project.tagsUpdatedAt ?? project.configUpdatedAt ?? 0
    project.tags = normalizeProjectTags(updates.tags)
    project.tagsUpdatedAt = Math.max(now, previousTagsAt + 1)
  } else if (
    touchedPortableConfig &&
    project.tags !== undefined &&
    project.tagsUpdatedAt === undefined
  ) {
    // Why: an unrelated portable edit must not lend its newer configUpdatedAt to tags this row never re-saved.
    project.tagsUpdatedAt = project.configUpdatedAt ?? 0
  }
  if ('localWindowsRuntimePreference' in updates) {
    for (const repoId of project.sourceRepoIds) {
      bumpLocalWorktreeScanGeneration(repoId)
    }
    if (updates.localWindowsRuntimePreference === undefined) {
      delete project.localWindowsRuntimePreference
    } else {
      project.localWindowsRuntimePreference = normalizeProjectRuntimePreference(
        updates.localWindowsRuntimePreference
      )
    }
  }
  if (touchedPortableConfig) {
    project.configUpdatedAt = Math.max(now, (project.configUpdatedAt ?? 0) + 1)
  }
  project.updatedAt = now
}

export function removeStandaloneProjectRecord(
  state: ProjectRecordState,
  projectId: string
): { project: Project; removedSetups: boolean } | null {
  const index = state.projects.findIndex((entry) => entry.id === projectId)
  if (index === -1) {
    return null
  }
  const project = state.projects[index]!
  if (!project.isStandalone) {
    throw new Error(`Cannot delete repo-derived project directly: ${projectId}`)
  }
  state.projects.splice(index, 1)
  const remainingSetups = state.projectHostSetups.filter(
    (setup) => setup.projectId !== projectId || Boolean(setup.repoId)
  )
  const removedSetups = remainingSetups.length !== state.projectHostSetups.length
  if (removedSetups) {
    state.projectHostSetups = remainingSetups
  }
  return { project: { ...project }, removedSetups }
}
