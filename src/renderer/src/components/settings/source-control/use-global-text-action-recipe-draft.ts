import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type {
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { replaySourceControlAiModelEdits } from '../../../../../shared/source-control/ai/settings/source-control-ai-action-model-edits'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  setSourceControlActionDefault,
  type GlobalAiTextActionId
} from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { replayGlobalTextModelEdits } from './text-actions/source-control-text-action-model-replay'
import type { ActionRecipeDraftValue } from './source-control-ai-action-recipe-draft'

type OwnerDraftState = {
  commandInputTemplate?: string
  agentArgs?: string
  modelChoice?: ActionRecipeDraftValue['modelChoice']
  modelEdits?: ActionRecipeDraftValue['modelEdits']
  customCommandDraft: string | null
}

function isOwnerDraftEmpty(draft: OwnerDraftState): boolean {
  return (
    draft.commandInputTemplate === undefined &&
    draft.agentArgs === undefined &&
    !draft.modelEdits?.length &&
    draft.customCommandDraft === null
  )
}

/** Draft, save, and dirty tracking for a recipe card that only global settings own. */
export function useGlobalTextActionRecipeDraft({
  actionId,
  settings,
  sourceControlAiOverride,
  ownerKey = 'local',
  remoteHost = false,
  writeSourceControlAiSettings,
  onDirtyChange,
  onSaveError
}: {
  actionId: GlobalAiTextActionId
  settings: GlobalSettings
  /** When editing a paired remote host, pass its normalized sourceControlAi instead of local settings (#72122). */
  sourceControlAiOverride?: SourceControlAiSettings
  /** Drafts are preserved per host key so switching hosts does not discard edits (#72122). */
  ownerKey?: string
  /** Remote hosts store their own model choice locally without desktop's other repo host keys. */
  remoteHost?: boolean
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  onSaveError: (error: unknown) => void
}) {
  const config = useMemo(
    () =>
      sourceControlAiOverride ??
      normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi),
    [sourceControlAiOverride, settings.sourceControlAi, settings.commitMessageAi]
  )
  const recipe = config.actions?.[actionId]
  const persistedModelChoice = config.modelOverridesByOperation?.[actionId]
  const persisted = useMemo<ActionRecipeDraftValue>(
    () => ({
      commandInputTemplate:
        recipe?.commandInputTemplate ?? DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES[actionId],
      agentArgs: recipe?.agentArgs ?? '',
      modelChoice: persistedModelChoice
    }),
    [actionId, recipe, persistedModelChoice]
  )
  const [draftsByOwner, setDraftsByOwner] = useState<Record<string, OwnerDraftState>>({})
  const [savingOwnerKey, setSavingOwnerKey] = useState<string | null>(null)
  const ownerDraft = draftsByOwner[ownerKey]
  const isSaving = savingOwnerKey === ownerKey
  // Unedited fields follow live persisted values so saving one field never reverts another editor's changes.
  const value = useMemo<ActionRecipeDraftValue>(
    () => ({
      commandInputTemplate: ownerDraft?.commandInputTemplate ?? persisted.commandInputTemplate,
      agentArgs: ownerDraft?.agentArgs ?? persisted.agentArgs,
      modelChoice: ownerDraft?.modelEdits?.length ? ownerDraft.modelChoice : persisted.modelChoice,
      ...(ownerDraft?.modelEdits?.length ? { modelEdits: ownerDraft.modelEdits } : {})
    }),
    [ownerDraft, persisted]
  )
  const customCommand = ownerDraft?.customCommandDraft ?? config.customAgentCommand
  const customCommandDirty = customCommand !== config.customAgentCommand
  const recipeDirty = JSON.stringify(value) !== JSON.stringify(persisted)
  const dirty = recipeDirty || customCommandDirty
  const hasInactiveDraft = Object.keys(draftsByOwner).some((key) => key !== ownerKey)
  const anyDirty = dirty || hasInactiveDraft
  const onDirtyChangeRef = useRef(onDirtyChange)
  useLayoutEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])
  useLayoutEffect(() => {
    onDirtyChangeRef.current?.(anyDirty)
  }, [anyDirty])
  const isMountedRef = useRef(false)
  const clearDirtyOnUnmount = useCallback((node: HTMLSpanElement | null): void => {
    isMountedRef.current = node !== null
    if (node === null) {
      onDirtyChangeRef.current?.(false)
    }
  }, [])

  const updateDraft = (next: ActionRecipeDraftValue): void => {
    setDraftsByOwner((prev) => {
      const existing = prev[ownerKey] ?? { customCommandDraft: null }
      const nextTemplate =
        next.commandInputTemplate !== persisted.commandInputTemplate
          ? next.commandInputTemplate
          : undefined
      const nextArgs = next.agentArgs !== persisted.agentArgs ? next.agentArgs : undefined
      const updated: OwnerDraftState = {
        ...existing,
        ...(nextTemplate !== undefined ? { commandInputTemplate: nextTemplate } : {}),
        ...(nextArgs !== undefined ? { agentArgs: nextArgs } : {}),
        ...(next.modelEdits?.length
          ? { modelChoice: next.modelChoice, modelEdits: next.modelEdits }
          : {})
      }
      if (nextTemplate === undefined) {
        delete updated.commandInputTemplate
      }
      if (nextArgs === undefined) {
        delete updated.agentArgs
      }
      if (!next.modelEdits?.length) {
        delete updated.modelChoice
        delete updated.modelEdits
      }
      if (isOwnerDraftEmpty(updated)) {
        const cleaned = { ...prev }
        delete cleaned[ownerKey]
        return cleaned
      }
      return { ...prev, [ownerKey]: updated }
    })
    onDirtyChange?.(
      JSON.stringify(next) !== JSON.stringify(persisted) || customCommandDirty || hasInactiveDraft
    )
  }

  const updateCustomCommandDraft = (next: string): void => {
    const changed = next !== config.customAgentCommand
    setDraftsByOwner((prev) => {
      const existing = prev[ownerKey] ?? { customCommandDraft: null }
      const updated: OwnerDraftState = {
        ...existing,
        customCommandDraft: changed ? next : null
      }
      if (isOwnerDraftEmpty(updated)) {
        const cleaned = { ...prev }
        delete cleaned[ownerKey]
        return cleaned
      }
      return { ...prev, [ownerKey]: updated }
    })
    onDirtyChange?.(recipeDirty || changed || hasInactiveDraft)
  }

  const discard = (): void => {
    setDraftsByOwner((prev) => {
      if (!Object.hasOwn(prev, ownerKey)) {
        return prev
      }
      const next = { ...prev }
      delete next[ownerKey]
      return next
    })
    onDirtyChange?.(hasInactiveDraft)
  }

  const save = async (): Promise<void> => {
    if (!dirty || isSaving) {
      return
    }
    const saveOwnerKey = ownerKey
    const savedTemplate = ownerDraft?.commandInputTemplate
    const savedArgs = ownerDraft?.agentArgs
    const savedModelEdits = ownerDraft?.modelEdits
    const savedCustomCommand = customCommandDirty ? customCommand : null
    const hasRecipeFieldEdits = savedTemplate !== undefined || savedArgs !== undefined
    setSavingOwnerKey(saveOwnerKey)
    try {
      await writeSourceControlAiSettings((current) => ({
        ...(hasRecipeFieldEdits
          ? {
              actions: setSourceControlActionDefault(current.actions, actionId, {
                ...(savedTemplate !== undefined ? { commandInputTemplate: savedTemplate } : {}),
                ...(savedArgs !== undefined ? { agentArgs: savedArgs } : {})
              })
            }
          : {}),
        ...(savedModelEdits?.length
          ? {
              modelOverridesByOperation: {
                ...current.modelOverridesByOperation,
                [actionId]: remoteHost
                  ? replaySourceControlAiModelEdits({
                      target: { type: 'global' },
                      settings: { sourceControlAi: current },
                      actionId,
                      edits: savedModelEdits,
                      hostKeys: []
                    })
                  : replayGlobalTextModelEdits(current, actionId, savedModelEdits)
              }
            }
          : {}),
        ...(savedCustomCommand !== null ? { customAgentCommand: savedCustomCommand } : {})
      }))
      if (!isMountedRef.current) {
        return
      }
      setSavingOwnerKey((currentSaving) => (currentSaving === saveOwnerKey ? null : currentSaving))
      setDraftsByOwner((prev) => {
        const currentOwnerDraft = prev[saveOwnerKey]
        if (!currentOwnerDraft) {
          return prev
        }
        const updated: OwnerDraftState = {
          ...(currentOwnerDraft.commandInputTemplate !== savedTemplate
            ? { commandInputTemplate: currentOwnerDraft.commandInputTemplate }
            : {}),
          ...(currentOwnerDraft.agentArgs !== savedArgs
            ? { agentArgs: currentOwnerDraft.agentArgs }
            : {}),
          ...(currentOwnerDraft.modelEdits !== savedModelEdits &&
          currentOwnerDraft.modelEdits?.length
            ? {
                modelChoice: currentOwnerDraft.modelChoice,
                modelEdits: currentOwnerDraft.modelEdits
              }
            : {}),
          customCommandDraft:
            currentOwnerDraft.customCommandDraft !== savedCustomCommand
              ? currentOwnerDraft.customCommandDraft
              : null
        }
        if (isOwnerDraftEmpty(updated)) {
          const next = { ...prev }
          delete next[saveOwnerKey]
          return next
        }
        return { ...prev, [saveOwnerKey]: updated }
      })
    } catch (error) {
      if (isMountedRef.current) {
        setSavingOwnerKey((currentSaving) =>
          currentSaving === saveOwnerKey ? null : currentSaving
        )
      }
      onSaveError(error)
    }
  }

  const saveAgent = async (selected: string): Promise<void> => {
    const agentId =
      selected === '__default_agent__'
        ? null
        : selected === CUSTOM_AGENT_ID
          ? CUSTOM_AGENT_ID
          : isTuiAgent(selected)
            ? selected
            : null
    try {
      await writeSourceControlAiSettings((current) => ({
        actions: setSourceControlActionDefault(current.actions, actionId, { agentId })
      }))
    } catch (error) {
      onSaveError(error)
    }
  }

  const appendVariable = (variable: string): void => {
    const template = value.commandInputTemplate
    const separator = template.endsWith('\n') || template.length === 0 ? '' : ' '
    updateDraft({ ...value, commandInputTemplate: `${template}${separator}{${variable}}` })
  }

  return {
    config,
    recipe,
    persisted,
    value,
    dirty,
    customCommand,
    customCommandDirty,
    isSaving,
    clearDirtyOnUnmount,
    updateDraft,
    updateCustomCommandDraft,
    discard,
    save,
    saveAgent,
    appendVariable
  }
}
