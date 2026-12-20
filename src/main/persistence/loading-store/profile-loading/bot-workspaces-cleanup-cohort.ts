import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { normalizeWorkspaceCleanupRules } from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { StoreRuntimeState } from '../store-runtime-state'
import { isTelemetryOnlyProfile } from './new-profile-cohort-seeds'

/** Delete finished bot workspaces starts on for new profiles; profiles saved before without a choice keep it off. */
export function keepBotWorkspacesCleanupOffForExistingProfiles(
  state: PersistedState,
  savedProfile: unknown,
  runtime: Pick<StoreRuntimeState, 'loadNeedsSave'>
): PersistedState {
  if (!isRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)) {
    return state
  }
  const savedSettings = isRecord(savedProfile.settings) ? savedProfile.settings : undefined
  const missingGlobalChoice = !hasSavedBotWorkspacesChoice(savedSettings?.workspaceCleanupPolicy)

  let rawReposById: Map<string, Record<string, unknown>> | undefined
  let repos: PersistedState['repos'] | undefined
  for (let index = 0; index < state.repos.length; index += 1) {
    const repo = state.repos[index]
    if (repo.workspaceCleanupPolicy?.mode !== 'custom') {
      continue
    }
    rawReposById ??= indexRawSavedRepos(savedProfile.repos)
    const rawSavedRepo = rawReposById.get(repo.id)
    const rawPolicy = isRecord(rawSavedRepo?.workspaceCleanupPolicy)
      ? rawSavedRepo.workspaceCleanupPolicy
      : undefined
    if (hasSavedBotWorkspacesChoice(rawPolicy?.rules)) {
      continue
    }
    repos ??= [...state.repos]
    repos[index] = {
      ...repo,
      workspaceCleanupPolicy: {
        ...repo.workspaceCleanupPolicy,
        rules: {
          ...normalizeWorkspaceCleanupRules(repo.workspaceCleanupPolicy.rules),
          botWorkspaces: { enabled: false }
        }
      }
    }
  }

  const changed = missingGlobalChoice || repos !== undefined
  if (!changed) {
    return state
  }
  runtime.loadNeedsSave = true
  return {
    ...state,
    ...(repos !== undefined ? { repos } : {}),
    ...(missingGlobalChoice
      ? {
          settings: {
            ...state.settings,
            workspaceCleanupPolicy: {
              ...normalizeWorkspaceCleanupRules(state.settings.workspaceCleanupPolicy),
              botWorkspaces: { enabled: false }
            }
          }
        }
      : {})
  }
}

function hasSavedBotWorkspacesChoice(policy: unknown): boolean {
  return (
    isRecord(policy) &&
    isRecord(policy.botWorkspaces) &&
    typeof policy.botWorkspaces.enabled === 'boolean'
  )
}

function indexRawSavedRepos(value: unknown): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  if (!Array.isArray(value)) {
    return map
  }
  for (const entry of value) {
    if (isRecord(entry) && typeof entry.id === 'string') {
      map.set(entry.id, entry)
    }
  }
  return map
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
