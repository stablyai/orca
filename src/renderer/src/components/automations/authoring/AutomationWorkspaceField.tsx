import { Info } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CreateFromPicker } from '@/components/repo/CreateFromPicker'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationWorkspaceMode } from '../../../../../shared/automations/automation-definition'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import { WorkspaceCombobox } from './WorkspaceCombobox'
import type { AutomationDraft } from './AutomationEditorDialog'
import type { AutomationWorkspaceStatus } from './automation-workspace-availability'

type AutomationWorkspaceFieldProps = {
  draft: AutomationDraft
  worktrees: Worktree[]
  repoMap: Map<string, Repo>
  workspaceStatus?: AutomationWorkspaceStatus
  pickerTriggerClassName: string
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationWorkspaceField({
  draft,
  worktrees,
  repoMap,
  workspaceStatus = 'present',
  pickerTriggerClassName,
  onDraftChange
}: AutomationWorkspaceFieldProps): React.JSX.Element {
  const t = useTranslate()
  const missingWorkspace = workspaceStatus === 'confirmed-absent'
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={
        <span className="inline-flex items-center gap-1">
          {t('auto.components.automations.AutomationEditorDialog.b28b140eaf', 'Workspace')}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t(
                  'auto.components.automations.AutomationEditorDialog.2c3fd9bfa1',
                  'Workspace mode help'
                )}
                className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Info className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6} className="max-w-72">
              {t(
                'auto.components.automations.AutomationEditorDialog.6f9610e667',
                'Worktree runs in the selected workspace. New run creates a fresh workspace from the selected branch each time.'
              )}
            </TooltipContent>
          </Tooltip>
        </span>
      }
    >
      <div className="grid gap-2">
        <ToggleGroup
          type="single"
          spacing={1}
          value={draft.workspaceMode}
          onValueChange={(workspaceMode) =>
            workspaceMode &&
            onDraftChange((current) => ({
              ...current,
              workspaceMode: workspaceMode as AutomationWorkspaceMode,
              reuseSession: workspaceMode === 'existing' ? current.reuseSession : false
            }))
          }
          size="sm"
          variant="segmented-card"
        >
          <ToggleGroupItem value="existing">
            {t('auto.components.automations.AutomationEditorDialog.a2e688226d', 'Worktree')}
          </ToggleGroupItem>
          <ToggleGroupItem value="new_per_run">
            {t('auto.components.automations.AutomationEditorDialog.6ff66f9012', 'New run')}
          </ToggleGroupItem>
        </ToggleGroup>
        {draft.workspaceMode === 'existing' ? (
          <>
            <WorkspaceCombobox
              worktrees={worktrees}
              value={draft.workspaceId}
              invalid={missingWorkspace}
              placeholder={
                missingWorkspace
                  ? t(
                      'auto.components.automations.WorkspaceCombobox.deletedPlaceholder',
                      'Deleted workspace — select another'
                    )
                  : workspaceStatus === 'loading'
                    ? t(
                        'auto.components.automations.WorkspaceCombobox.loadingPlaceholder',
                        'Loading workspaces…'
                      )
                    : undefined
              }
              triggerClassName={`min-w-0 ${pickerTriggerClassName}`}
              onValueChange={(workspaceId) =>
                onDraftChange((current) => ({ ...current, workspaceId }))
              }
            />
            {missingWorkspace ? (
              <p className="text-xs text-status-warning-text">
                {worktrees.length > 0
                  ? t(
                      'auto.components.automations.AutomationWorkspaceField.deletedHint',
                      'Previous workspace was deleted. Choose another workspace or switch to New run.'
                    )
                  : t(
                      'auto.components.automations.AutomationWorkspaceField.deletedEmptyHint',
                      'Previous workspace was deleted and this project has no workspaces. Switch to New run or pick another project.'
                    )}
              </p>
            ) : workspaceStatus === 'error' ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.automations.AutomationWorkspaceField.loadErrorHint',
                  'Could not load workspaces for this host.'
                )}
              </p>
            ) : null}
          </>
        ) : (
          <CreateFromPicker
            // Reset project-specific branch search before paint when the project changes.
            key={draft.projectId}
            repoId={draft.projectId}
            repoMap={repoMap}
            worktrees={worktrees}
            value={draft.baseBranch}
            triggerClassName={`min-w-0 ${pickerTriggerClassName}`}
            onValueChange={(baseBranch) => onDraftChange((current) => ({ ...current, baseBranch }))}
          />
        )}
      </div>
    </Field>
  )
}
