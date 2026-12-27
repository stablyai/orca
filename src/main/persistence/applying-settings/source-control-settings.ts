import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeGiteaApiBaseUrlSetting } from '../../../shared/source-control/gitea-settings'
import { mergeLegacyCommitMessageAiIntoSourceControlAi } from '../../../shared/source-control/ai/settings/source-control-ai-legacy-reconciliation'
import { projectSourceControlAiToLegacyCommitMessageAi } from '../../../shared/source-control/ai/settings/source-control-ai-legacy-projection'
import { normalizeSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  SOURCE_CONTROL_TEXT_ACTION_IDS
} from '../../../shared/source-control/ai/recipes/source-control-ai-actions'

export function retireLegacyInstructionsForClearedTextActionRecipes(
  sourceControlAi: GlobalSettings['sourceControlAi'],
  previousSettings: GlobalSettings
): GlobalSettings['sourceControlAi'] {
  if (!sourceControlAi?.actions) {
    return sourceControlAi
  }

  const previousSourceControlAi = normalizeSourceControlAiSettings(
    previousSettings.sourceControlAi,
    previousSettings.commitMessageAi
  )
  let instructionsByOperation = sourceControlAi.instructionsByOperation
  let changed = false
  for (const actionId of SOURCE_CONTROL_TEXT_ACTION_IDS) {
    if (
      sourceControlAi.actions[actionId]?.commandInputTemplate !==
      DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES[actionId]
    ) {
      continue
    }
    if (
      previousSourceControlAi.actions?.[actionId]?.commandInputTemplate ===
        DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES[actionId] ||
      instructionsByOperation?.[actionId] !==
        previousSourceControlAi.instructionsByOperation[actionId]
    ) {
      continue
    }
    if (instructionsByOperation?.[actionId] === '') {
      continue
    }
    // Empty overrides suppress legacy prompts; {basePrompt} explicitly clears customization.
    instructionsByOperation = { ...instructionsByOperation, [actionId]: '' }
    changed = true
  }

  return changed ? { ...sourceControlAi, instructionsByOperation } : sourceControlAi
}

export function reconcileSourceControlSettingsUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): void {
  if ('giteaApiBaseUrl' in updates) {
    updates.giteaApiBaseUrl = normalizeGiteaApiBaseUrlSetting(updates.giteaApiBaseUrl)
  }
  if ('sourceControlAi' in updates) {
    updates.sourceControlAi = retireLegacyInstructionsForClearedTextActionRecipes(
      updates.sourceControlAi,
      current
    )
    const normalizedSourceControlAi = normalizeSourceControlAiSettings(
      updates.sourceControlAi,
      current.commitMessageAi
    )
    updates.sourceControlAi = normalizedSourceControlAi
    updates.commitMessageAi = projectSourceControlAiToLegacyCommitMessageAi(
      normalizedSourceControlAi,
      current.commitMessageAi
    )
  } else if ('commitMessageAi' in updates) {
    updates.sourceControlAi = mergeLegacyCommitMessageAiIntoSourceControlAi(
      current.sourceControlAi,
      updates.commitMessageAi
    )
  }
}
