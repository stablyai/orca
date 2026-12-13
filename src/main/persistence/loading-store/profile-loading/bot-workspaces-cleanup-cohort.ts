import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeWorkspaceCleanupRules
} from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { isTelemetryOnlyProfile } from './new-profile-cohort-seeds'

/** Delete finished bot workspaces starts on for new profiles; profiles saved before without a choice keep it off. */
export function keepBotWorkspacesCleanupOffForExistingProfiles(
  state: PersistedState,
  savedProfile: unknown,
  markNeedsSave: () => void
): PersistedState {
  if (!isRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)) {
    return state
  }
  const saved = isRecord(savedProfile.settings) ? savedProfile.settings : undefined
  const missingGlobalChoice = !hasSavedBotWorkspacesChoice(saved?.workspaceCleanupPolicy)

  let repos: PersistedState['repos'] | undefined
  for (let index = 0; index < state.repos.length; index += 1) {
    const repo = state.repos[index]
    if (
      repo.workspaceCleanupPolicy?.mode !== 'custom' ||
      hasSavedBotWorkspacesChoice(repo.workspaceCleanupPolicy.rules)
    ) {
      continue
    }
    repos ??= [...state.repos]
    repos[index] = {
      ...repo,
      workspaceCleanupPolicy: {
        mode: 'custom',
        rules: {
          ...normalizeWorkspaceCleanupRules(repo.workspaceCleanupPolicy.rules),
          botWorkspaces: { enabled: false }
        }
      }
    }
  }

  if (!missingGlobalChoice && repos === undefined) {
    return state
  }
  markNeedsSave()
  return {
    ...state,
    ...(repos !== undefined ? { repos } : {}),
    ...(missingGlobalChoice
      ? {
          settings: {
            ...state.settings,
            workspaceCleanupPolicy: {
              ...(state.settings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()),
              botWorkspaces: { enabled: false }
            }
          }
        }
      : {})
  }
}

function hasSavedBotWorkspacesChoice(rules: unknown): boolean {
  return (
    isRecord(rules) &&
    isRecord(rules.botWorkspaces) &&
    typeof rules.botWorkspaces.enabled === 'boolean'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
