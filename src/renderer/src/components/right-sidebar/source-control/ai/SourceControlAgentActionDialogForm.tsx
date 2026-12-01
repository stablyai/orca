import type { AgentPickerEntry } from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  canonicalSourceControlActionSelection,
  type SelectedSourceControlActionRecipe
} from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import { Info, RefreshCw, RotateCcw, Settings, Sparkles, TriangleAlert } from 'lucide-react'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { sourceControlPickerDraft } from '../../../../lib/source-control/ai/source-control-agent-launch-picker'
import { Button } from '@/components/ui/button'
import { ResetWithUndoButton } from '@/components/reset-with-undo/ResetWithUndoButton'
import { DialogFooter } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import type { SourceControlLaunchActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { SourceControlActionVariableChips } from '../../../source-control/SourceControlActionVariableChips'
import { sourceControlActionRecipeSaveMatchesTarget } from './source-control-action-recipe-match'
import type {
  SourceControlAgentScopeNote,
  UseSourceControlAgentActionDialogResult
} from './source-control-agent-action-dialog-result'
import { useTranslate } from '@/i18n/use-translate'

/** Expose only delivery errors the user can fix before launch. */
export type SourceControlAgentActionDeliveryPlanState =
  | { status: 'idle' }
  | { status: 'error'; error: string }

type SourceControlAgentActionDialogFormProps = {
  actionId: SourceControlLaunchActionId
  baseCommandInput: string
  agentScopeNote: SourceControlAgentScopeNote | null
  agentOptions: AgentCatalogEntry[]
  selectedAgent: TuiAgent | null
  hasEnabledAgents: boolean
  detecting: boolean
  surfaceRows: UseSourceControlAgentActionDialogResult['surfaceRows']
  statusCopy: string | null
  agentArgs: string
  /** False when the launch would be structured native chat; the field is then absent, not disabled. */
  agentArgsApply: boolean
  recipe: SelectedSourceControlActionRecipe
  commandTemplate: string
  savedCommandInputTemplate?: string | null
  saveLaunchRecipe: boolean
  saveTargetValue: string
  saveTargets: { value: string; label: string }[]
  settings: GlobalSettings | null
  repo: Pick<Repo, 'id' | 'sourceControlAi'> | null
  canSaveAgentDefault: boolean
  deliveryPlan: SourceControlAgentActionDeliveryPlanState
  canStart: boolean
  isCreateAccepted?: boolean
  isStarting: boolean
  startLabel: string
  onAgentPick: UseSourceControlAgentActionDialogResult['onAgentPick']
  onAgentArgsChange: (value: string) => void
  onCommandTemplateChange: (value: string) => void
  onSaveLaunchRecipeChange: (value: boolean) => void
  onSaveAgentDefaultChange: (value: string) => void
  onOpenSettings?: () => void
  onCancel: () => void
  onStart: () => void
}

function sourceControlLaunchSaveTargetFromValue(
  value: string,
  repo: Pick<Repo, 'id'> | null
): SourceControlAiWriteTarget | null {
  if (value === 'repo' && repo?.id) {
    return { type: 'repo', repoId: repo.id }
  }
  if (value === 'global') {
    return { type: 'global' }
  }
  return null
}

export function SourceControlAgentActionDialogForm({
  actionId,
  baseCommandInput,
  agentScopeNote,
  selectedAgent,
  hasEnabledAgents,
  detecting,
  surfaceRows,
  statusCopy,
  recipe,
  commandTemplate,
  savedCommandInputTemplate,
  saveLaunchRecipe,
  saveTargetValue,
  saveTargets,
  settings,
  repo,
  canSaveAgentDefault,
  deliveryPlan,
  canStart,
  isCreateAccepted = false,
  isStarting,
  startLabel,
  onAgentPick,
  onCommandTemplateChange,
  onSaveLaunchRecipeChange,
  onSaveAgentDefaultChange,
  onOpenSettings,
  onCancel,
  onStart
}: SourceControlAgentActionDialogFormProps): React.JSX.Element {
  const t = useTranslate()
  const defaultCommandTemplate = savedCommandInputTemplate ?? '{basePrompt}'
  const commandTemplateIncludesBasePrompt = commandTemplate.includes('{basePrompt}')
  const selectedRecipe = recipe
  const selectedSaveTarget = sourceControlLaunchSaveTargetFromValue(saveTargetValue, repo)
  // Copy describes only the selected save target, which is the only one start/save writes.
  const selectedLaunchRecipeAlreadySaved = Boolean(
    selectedRecipe &&
    selectedSaveTarget &&
    sourceControlActionRecipeSaveMatchesTarget({
      actionId,
      target: selectedSaveTarget,
      recipe: selectedRecipe,
      settings,
      repo
    })
  )
  const showSaveLaunchRecipe = Boolean(canSaveAgentDefault && selectedAgent)
  const saveScopeTargets = saveTargets.filter((target) => target.value !== 'none')
  const effectiveStartLabel =
    showSaveLaunchRecipe && saveLaunchRecipe && !selectedLaunchRecipeAlreadySaved
      ? t(
          'auto.components.right.sidebar.SourceControlAgentActionDialogForm.5421a96acb',
          'Save & start agent'
        )
      : startLabel

  const currentPick = useRef(onAgentPick)
  useLayoutEffect(() => {
    currentPick.current = onAgentPick
  }, [onAgentPick])
  const onPickerPick = useCallback<
    NonNullable<React.ComponentProps<typeof AgentLaunchPicker>['onPick']>
  >((agent, draft, entry, surface) => currentPick.current(agent, surface, draft, entry), [])
  const selectedSetup = surfaceRows.launchSelection ?? canonicalSourceControlActionSelection(recipe)
  const {
    agentId,
    agentArgs: sourceArgs,
    argumentChoices,
    surface: sourceSurface
  } = selectedSetup.current
  const source = selectedSetup.source
  const setupSelection = useMemo(
    () => ({
      current: { agentId, agentArgs: sourceArgs, argumentChoices, surface: sourceSurface },
      source
    }),
    [agentId, sourceArgs, argumentChoices, sourceSurface, source]
  )
  const draftForEntry = useCallback(
    (entry: AgentPickerEntry) =>
      sourceControlPickerDraft(
        setupSelection,
        entry,
        (selectedAgent === entry.agent ? surfaceRows.surface : undefined) ?? entry.defaultSurface,
        selectedAgent
      ),
    [setupSelection, surfaceRows.surface, selectedAgent]
  )
  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="min-h-0 min-w-0 max-h-[min(60vh,31rem)] space-y-4 overflow-y-auto pr-1 scrollbar-sleek">
        <div className="space-y-2">
          <Label className="text-xs">
            {t(
              'auto.components.right.sidebar.SourceControlAgentActionDialogForm.15c5d85706',
              'Agent'
            )}
          </Label>
          {hasEnabledAgents || selectedAgent ? (
            <AgentLaunchPicker
              model={surfaceRows.model}
              worktreeId={surfaceRows.worktreeId}
              agent={selectedAgent}
              cli={surfaceRows.selection.cli}
              disabled={!surfaceRows.selection.ready || isStarting}
              draftForEntry={draftForEntry}
              onPick={onPickerPick}
            />
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span>
                {detecting
                  ? t(
                      'auto.components.right.sidebar.SourceControlAgentActionDialogForm.c7ff8cef11',
                      'Detecting agents...'
                    )
                  : t(
                      'auto.components.right.sidebar.SourceControlAgentActionDialogForm.1d47db9bf0',
                      'No enabled agents'
                    )}
              </span>
              {onOpenSettings ? (
                <Button type="button" variant="ghost" size="xs" onClick={onOpenSettings}>
                  <Settings className="size-3.5" />
                  {t(
                    'auto.components.right.sidebar.SourceControlAgentActionDialogForm.b99c33cec5',
                    'Settings'
                  )}
                </Button>
              ) : null}
            </div>
          )}
          {statusCopy ? (
            <p className="flex items-start gap-1.5 text-[11px] text-destructive">
              <TriangleAlert className="mt-px size-3 shrink-0" />
              <span>{statusCopy}</span>
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Label htmlFor="source-control-agent-command-input" className="text-xs">
                {t(
                  'auto.components.right.sidebar.SourceControlAgentActionDialogForm.f4f3c9ca4a',
                  'Prompt template'
                )}
              </Label>
              <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                {t(
                  'auto.components.right.sidebar.SourceControlAgentActionDialogForm.5c75b24735',
                  'Customize what the agent receives before Orca starts it.'
                )}
              </p>
            </div>
            <ResetWithUndoButton
              variant="ghost"
              size="xs"
              disabled={commandTemplate === defaultCommandTemplate}
              undoLabel={t(
                'auto.components.right.sidebar.SourceControlAgentActionDialogForm.f4f3c9ca4a',
                'Prompt template'
              )}
              onReset={() => {
                onCommandTemplateChange(defaultCommandTemplate)
                return () => onCommandTemplateChange(commandTemplate)
              }}
            >
              <RotateCcw className="size-3.5" />
              {t(
                'auto.components.right.sidebar.SourceControlAgentActionDialogForm.7ec6abbf2a',
                'Reset'
              )}
            </ResetWithUndoButton>
          </div>
          <textarea
            id="source-control-agent-command-input"
            rows={7}
            value={commandTemplate}
            onChange={(event) => onCommandTemplateChange(event.target.value)}
            className="box-border min-h-[6.5rem] min-w-0 w-full max-w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
            spellCheck={false}
          />
          <SourceControlActionVariableChips
            actionId={actionId}
            variablePreviews={{ basePrompt: baseCommandInput }}
            onInsert={(variable) => {
              const separator =
                commandTemplate.endsWith('\n') || commandTemplate.length === 0 ? '' : ' '
              onCommandTemplateChange(`${commandTemplate}${separator}{${variable}}`)
            }}
          />
          {!commandTemplateIncludesBasePrompt ? (
            <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px] leading-4 text-destructive">
              <TriangleAlert className="mt-px size-3 shrink-0" />
              <span>
                {t(
                  'auto.components.right.sidebar.SourceControlAgentActionDialogForm.23280cbab1',
                  "This template does not include {basePrompt}, so the agent will not receive Orca's default prompt."
                )}
              </span>
            </p>
          ) : null}
        </div>

        {showSaveLaunchRecipe && agentScopeNote ? (
          <div className="flex items-start gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground">
            <Info className="mt-px size-3 shrink-0" />
            <span>
              {t(
                'auto.components.right.sidebar.SourceControlAgentActionDialogForm.repoAgentOverrideNote',
                'This repository overrides your global default ({{global}}) and currently runs {{effective}}. Save to this repository to change what runs here.',
                {
                  effective: agentScopeNote.effectiveAgentLabel,
                  global: agentScopeNote.globalAgentLabel
                }
              )}
            </span>
          </div>
        ) : null}

        {showSaveLaunchRecipe ? (
          <div
            className={cn(
              'space-y-2 rounded-md border border-border bg-background p-3',
              saveLaunchRecipe && 'border-foreground shadow-[inset_0_0_0_1px_var(--foreground)]'
            )}
          >
            <label className="grid cursor-pointer grid-cols-[1rem_1fr] items-start gap-2.5">
              <input
                type="checkbox"
                checked={saveLaunchRecipe}
                onChange={(event) => onSaveLaunchRecipeChange(event.target.checked)}
                className="mt-0.5 size-3.5 accent-foreground"
              />
              <span>
                <span className="block text-xs font-semibold">
                  {selectedLaunchRecipeAlreadySaved
                    ? t(
                        'auto.components.right.sidebar.SourceControlAgentActionDialogForm.b0da3a4d3e',
                        'Launch recipe already saved'
                      )
                    : t(
                        'auto.components.right.sidebar.SourceControlAgentActionDialogForm.c29f9cf266',
                        "Save this prompt and don't show this review next time"
                      )}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
                  {selectedLaunchRecipeAlreadySaved
                    ? t(
                        'auto.components.right.sidebar.SourceControlAgentActionDialogForm.bff4795a6d',
                        'Change the agent, arguments, or prompt template to update the saved recipe.'
                      )
                    : t(
                        'auto.components.right.sidebar.SourceControlAgentActionDialogForm.6cefcdfba1',
                        'You can change it later in Source Control AI settings.'
                      )}
                </span>
              </span>
            </label>
            {saveLaunchRecipe ? (
              <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2 border-t border-border pt-2">
                <span className="text-[11px] text-muted-foreground">
                  {t(
                    'auto.components.right.sidebar.SourceControlAgentActionDialogForm.013c9ac04a',
                    'Save for'
                  )}
                </span>
                <Select value={saveTargetValue} onValueChange={onSaveAgentDefaultChange}>
                  <SelectTrigger size="sm" className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {saveScopeTargets.map((target) => (
                      <SelectItem key={target.value} value={target.value}>
                        {target.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>
        ) : null}

        {deliveryPlan.status === 'error' ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <span className="inline-flex items-start gap-2">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              {deliveryPlan.error}
            </span>
          </div>
        ) : null}
      </div>

      <DialogFooter className="flex-wrap gap-2 sm:justify-end">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={isCreateAccepted}
          onClick={onCancel}
        >
          {t(
            'auto.components.right.sidebar.SourceControlAgentActionDialogForm.ea4788705e',
            'Cancel'
          )}
        </Button>
        <Button type="button" size="sm" disabled={!canStart} onClick={onStart}>
          {isStarting ? (
            <RefreshCw className="size-4 animate-spin" />
          ) : (
            <Sparkles className="size-4" />
          )}
          {effectiveStartLabel}
        </Button>
      </DialogFooter>
    </div>
  )
}
