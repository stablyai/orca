import { useAppStore } from '@/store/index'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, Save, Sparkles, Terminal, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import {
  buildCommitMessageBaseEntries,
  useCommitMessagePickerDetection
} from '@/components/feature-wall/commit-pr-settings/ai-commit-pr-picker'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { planSourceControlTextGeneration } from '@/lib/source-control/ai/source-control-generation-plan'
import {
  CUSTOM_AGENT_ID,
  isCustomAgentId
} from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { ResolvedSourceControlAiGenerationParams } from '../../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { formatLinkedIssueTemplateValue } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import type { SourceControlTextActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import type { SourceControlRenderSettings } from '../listing/use-worktree-context'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useInlineSuccess } from '@/hooks/use-inline-success'
import { SourceControlActionVariableChips } from '../../../source-control/SourceControlActionVariableChips'
import {
  getTemplateWorkContextWarningCode,
  SourceControlTemplateWorkContextWarning
} from '../../../source-control/SourceControlTemplateWorkContextWarning'
import { buildBasePromptPreview } from './text-generation-prompt-preview'
import { sourceControlTextGenerationDefaultsMatchTarget } from './text-generation-defaults'
import {
  buildCommitMessageGenerationParams,
  type CommitMessageGenerationAgentChoice
} from './text-generation-params'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'

export type SourceControlTextGenerationSaveTarget = {
  target: SourceControlAiWriteTarget
  label: string
  successMessage: string
}

type SourceControlTextGenerationDialogFormProps = {
  actionId: SourceControlTextActionId
  generateLabel: string
  settings: SourceControlRenderSettings | null
  repo: Pick<Repo, 'id' | 'sourceControlAi' | 'connectionId' | 'executionHostId'> | null
  baseParams: ResolvedSourceControlAiGenerationParams | null
  /** Omitted by workspace-less callers (Settings dry-run); `null` means "linked to nothing". */
  linkedIssue?: number | null
  saveTargets: SourceControlTextGenerationSaveTarget[]
  onGenerate: (params: ResolvedSourceControlAiGenerationParams) => void
  onOpenChange: (open: boolean) => void
  onUnsavedDraftChange: (hasUnsavedDraft: boolean) => void
  onSaveDefaults: (
    target: SourceControlAiWriteTarget,
    params: ResolvedSourceControlAiGenerationParams
  ) => Promise<void> | void
}

export function sourceControlTextGenerationSaveTargetKey(
  target: SourceControlAiWriteTarget
): string {
  return target.type === 'repo' ? `repo:${target.repoId}` : 'global'
}

export function getDefaultSourceControlTextGenerationSaveTargetKey(
  saveTargets: SourceControlTextGenerationSaveTarget[]
): string {
  const defaultTarget =
    saveTargets.find((saveTarget) => saveTarget.target.type === 'global') ?? saveTargets[0]
  return defaultTarget ? sourceControlTextGenerationSaveTargetKey(defaultTarget.target) : 'global'
}

export function SourceControlTextGenerationDialogForm({
  actionId,
  generateLabel,
  settings,
  repo,
  baseParams,
  linkedIssue,
  saveTargets,
  onGenerate,
  onOpenChange,
  onUnsavedDraftChange,
  onSaveDefaults
}: SourceControlTextGenerationDialogFormProps): React.JSX.Element {
  const t = useTranslate()
  const baseEntries = useMemo(() => buildCommitMessageBaseEntries(actionId), [actionId])
  const { entries, model: pickerModel } = useCommitMessagePickerDetection(
    baseEntries,
    repo ? getRepoExecutionHostId(repo) : 'local',
    true
  )
  const showCustomAgent = Boolean(
    baseParams && (isCustomAgentId(baseParams.agentId) || baseParams.customAgentCommand?.trim())
  )
  const [agentId, setAgentId] = useState<CommitMessageGenerationAgentChoice>(
    baseParams?.agentId ?? ''
  )
  const [commandTemplate, setCommandTemplate] = useState(
    baseParams?.commandInputTemplate ?? '{basePrompt}'
  )
  const [agentArgs, setAgentArgs] = useState(baseParams?.agentArgs ?? '')
  const saved = useInlineSuccess()
  const revision = useRef(0)
  const [generationError, setGenerationError] = useState<string | null>(null)
  const [savingTargetKey, setSavingTargetKey] = useState<string | null>(null)
  const defaultSaveTargetKey = getDefaultSourceControlTextGenerationSaveTargetKey(saveTargets)
  const [saveTargetKey, setSaveTargetKey] = useState(defaultSaveTargetKey)
  const commandTemplateId = `source-control-${actionId}-command-template`
  const workContextWarningId = `${commandTemplateId}-work-context-error`
  const workContextWarningCode = getTemplateWorkContextWarningCode(actionId, commandTemplate)
  const selectedSaveTarget =
    saveTargets.find(
      (item) => sourceControlTextGenerationSaveTargetKey(item.target) === saveTargetKey
    ) ?? saveTargets[0]

  const buildParams = (settings: SourceControlRenderSettings | null) =>
    buildCommitMessageGenerationParams({
      agentId,
      commandTemplate,
      agentArgs,
      baseParams,
      settings,
      customAgentCommand: baseParams?.customAgentCommand
    })
  const params = buildParams(settings)
  // Only chips use workspace previews; synthetic planning keeps empty linkedIssue from blocking repo/global recipe saves.
  const variablePreviews = useMemo(() => {
    const previews: Record<string, string> = { basePrompt: buildBasePromptPreview(actionId) }
    if (linkedIssue !== undefined) {
      previews.linkedIssue = formatLinkedIssueTemplateValue(linkedIssue)
    }
    return previews
  }, [actionId, linkedIssue])
  const paramsPlanResult = params ? planSourceControlTextGeneration(actionId, params, t) : null
  const canRunGeneration = Boolean(params && paramsPlanResult?.ok)
  const saving = savingTargetKey !== null
  const defaultsAlreadySaved = Boolean(
    params &&
    selectedSaveTarget &&
    sourceControlTextGenerationDefaultsMatchTarget({
      actionId,
      target: selectedSaveTarget.target,
      params,
      settings,
      repo
    })
  )
  // A global save can match while a repository override keeps `baseParams` different.
  const hasUnsavedDraft =
    !defaultsAlreadySaved &&
    (agentId !== (baseParams?.agentId ?? '') ||
      commandTemplate.trim() !== (baseParams?.commandInputTemplate ?? '{basePrompt}').trim() ||
      agentArgs.trim() !== (baseParams?.agentArgs ?? '').trim())
  useEffect(() => {
    onUnsavedDraftChange(hasUnsavedDraft)
    return () => onUnsavedDraftChange(false)
  }, [hasUnsavedDraft, onUnsavedDraftChange])
  const allSaveTargetsAlreadySaved = Boolean(
    params &&
    saveTargets.length > 0 &&
    saveTargets.every((saveTarget) =>
      sourceControlTextGenerationDefaultsMatchTarget({
        actionId,
        target: saveTarget.target,
        params,
        settings,
        repo
      })
    )
  )
  const showSaveRecipeControl = Boolean(selectedSaveTarget && !allSaveTargetsAlreadySaved)
  const recipeText = t(
    'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.d91b0a189d',
    'Save recipe'
  )

  const clearFeedback = (): void => {
    revision.current += 1
    setGenerationError(null)
    saved.clear()
  }

  const handleSaveDefaults = async (
    saveTarget: SourceControlTextGenerationSaveTarget
  ): Promise<void> => {
    if (!params || saving || !paramsPlanResult?.ok) {
      setGenerationError(
        paramsPlanResult && !paramsPlanResult.ok
          ? paramsPlanResult.error
          : 'Choose an agent before saving defaults.'
      )
      return
    }
    clearFeedback()
    const savingRevision = revision.current
    setSavingTargetKey(sourceControlTextGenerationSaveTargetKey(saveTarget.target))
    await runWithFinally(
      async () => {
        try {
          await onSaveDefaults(saveTarget.target, params)
          saved.confirm(
            revision.current === savingRevision
              ? saveTarget.successMessage
              : saveTarget.target.type === 'repo'
                ? t(
                    'sourceControl.textGeneration.savedDraftRepo',
                    'Saved the earlier draft for this repository.'
                  )
                : t(
                    'sourceControl.textGeneration.savedDraftGlobal',
                    'Saved the earlier draft as the global default.'
                  )
          )
        } catch (error) {
          console.error('Failed to save Source Control AI defaults', error)
          setGenerationError(
            t(
              'sourceControl.actionSaveFailed',
              'Could not save this action. Try saving it again in Settings.'
            )
          )
        }
      },
      () => setSavingTargetKey(null)
    )
  }

  const handleGenerate = (): void => {
    if (!params || !paramsPlanResult?.ok) {
      setGenerationError(
        paramsPlanResult && !paramsPlanResult.ok
          ? paramsPlanResult.error
          : 'Choose an agent before generating.'
      )
      return
    }
    onGenerate(buildParams(useAppStore.getState().settings) ?? params)
    onOpenChange(false)
  }

  return (
    <>
      <div className="min-w-0 space-y-4">
        <div className="space-y-2">
          <Label className="text-xs">
            {t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.9c14186dd2',
              'Agent'
            )}
          </Label>
          <AgentLaunchPicker
            model={pickerModel}
            entries={entries}
            setupDisabled
            agent={agentId && !isCustomAgentId(agentId) ? agentId : null}
            triggerLabel={
              isCustomAgentId(agentId)
                ? t(
                    'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.914c8f6ac2',
                    'Custom command'
                  )
                : undefined
            }
            emptyLabel={t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.cce2cbd01d',
              'Choose agent'
            )}
            onPick={(agent) => {
              setAgentId(agent)
              clearFeedback()
            }}
            choices={
              showCustomAgent
                ? [
                    {
                      id: CUSTOM_AGENT_ID,
                      label: t(
                        'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.914c8f6ac2',
                        'Custom command'
                      ),
                      icon: <Terminal className="size-3.5 text-muted-foreground" />,
                      onSelect: () => {
                        setAgentId(CUSTOM_AGENT_ID)
                        clearFeedback()
                      }
                    }
                  ]
                : undefined
            }
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor={`source-control-${actionId}-cli-args`} className="text-xs">
            {t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.4eab815004',
              'CLI arguments'
            )}
          </Label>
          <Input
            id={`source-control-${actionId}-cli-args`}
            value={agentArgs}
            spellCheck={false}
            placeholder={t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.551ffd111b',
              '--model sonnet'
            )}
            onChange={(event) => {
              setAgentArgs(event.target.value)
              clearFeedback()
            }}
            className="h-8 font-mono text-xs"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor={commandTemplateId} className="text-xs">
            {t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.1f6fcfb6cf',
              'Command template'
            )}
          </Label>
          <textarea
            id={commandTemplateId}
            rows={8}
            value={commandTemplate}
            spellCheck={false}
            aria-invalid={workContextWarningCode !== null || undefined}
            aria-describedby={workContextWarningCode ? workContextWarningId : undefined}
            onChange={(event) => {
              setCommandTemplate(event.target.value)
              clearFeedback()
            }}
            className="box-border min-w-0 w-full max-w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive"
          />
          <SourceControlTemplateWorkContextWarning
            id={workContextWarningId}
            code={workContextWarningCode}
          />
          <SourceControlActionVariableChips
            actionId={actionId}
            variablePreviews={variablePreviews}
            onInsert={(variable) => {
              const separator =
                commandTemplate.endsWith('\n') || commandTemplate.length === 0 ? '' : ' '
              setCommandTemplate(`${commandTemplate}${separator}{${variable}}`)
              clearFeedback()
            }}
          />
        </div>

        {showSaveRecipeControl ? (
          <div className="space-y-2">
            <Label className="text-xs">
              {t(
                'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.d91b0a189d',
                'Save recipe'
              )}
            </Label>
            <Select
              value={saveTargetKey}
              onValueChange={(key) => {
                setSaveTargetKey(key)
                clearFeedback()
              }}
            >
              <SelectTrigger size="sm" density="compact" className="w-full" aria-label={recipeText}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {saveTargets.map((saveTarget) => {
                  const targetKey = sourceControlTextGenerationSaveTargetKey(saveTarget.target)
                  return (
                    <SelectItem key={targetKey} value={targetKey}>
                      {saveTarget.label}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {generationError ? (
          <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            {generationError}
          </p>
        ) : null}
      </div>

      <DialogFooter className="flex-wrap items-center sm:justify-end">
        {saved.statusRegion}
        {selectedSaveTarget && !defaultsAlreadySaved ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canRunGeneration || saving}
            onClick={() => void handleSaveDefaults(selectedSaveTarget)}
          >
            {savingTargetKey === saveTargetKey ? (
              <RefreshCw className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            {t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.25fcd8e49a',
              'Save defaults'
            )}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={!canRunGeneration || saving}
          onClick={handleGenerate}
        >
          <Sparkles className="size-4" />
          {generateLabel}
        </Button>
      </DialogFooter>
    </>
  )
}
