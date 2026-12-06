import crypto from 'node:crypto'
import type {
  Project,
  ProjectCreateArgs,
  ProjectHostSetup,
  ProjectUpdateArgs
} from '../../../shared/project/project-types'
import { normalizeProjectRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import { isValidEnvironmentVariableName } from '../../../shared/shell/launch/environment-overlay'

function assertValidNewProjectConfigEnvNames(
  nextConfig: Project['config'] | undefined,
  existingConfig?: Project['config']
): void {
  if (!nextConfig) {
    return
  }
  const existingEnvVars = existingConfig?.envVars ?? {}
  for (const [key, value] of Object.entries(nextConfig.envVars ?? {})) {
    if (
      !isValidEnvironmentVariableName(key) &&
      (!Object.hasOwn(existingEnvVars, key) || value !== existingEnvVars[key])
    ) {
      throw new Error(`Invalid environment variable name: ${key}`)
    }
  }
  const remainingInvalidSecrets = (existingConfig?.secretDeclarations ?? []).filter(
    (decl) => !isValidEnvironmentVariableName(decl.name)
  )
  for (const decl of nextConfig.secretDeclarations ?? []) {
    if (isValidEnvironmentVariableName(decl.name)) {
      continue
    }
    const matchIndex = remainingInvalidSecrets.findIndex(
      (existing) =>
        existing.name === decl.name &&
        // RPC OptionalString strips empty strings to undefined; match absent descriptions symmetrically.
        (existing.description || undefined) === (decl.description || undefined) &&
        (existing.required ?? undefined) === (decl.required ?? undefined) &&
        (existing.stage ?? undefined) === (decl.stage ?? undefined)
    )
    if (matchIndex === -1) {
      throw new Error(`Invalid environment variable name: ${decl.name}`)
    }
    remainingInvalidSecrets.splice(matchIndex, 1)
  }
}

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
  assertValidNewProjectConfigEnvNames(args.config)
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
  if ('config' in updates) {
    assertValidNewProjectConfigEnvNames(updates.config, project.config)
  }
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
