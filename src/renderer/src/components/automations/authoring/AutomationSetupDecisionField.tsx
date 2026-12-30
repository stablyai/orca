import React from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getVisibleAutomationSetupDecision } from './automation-setup-decision'
import type { AutomationDraft } from './AutomationEditorDialog'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'

type AutomationSetupDecisionFieldProps = {
  draft: AutomationDraft
  repos: readonly Repo[]
  projectHostSetups: readonly ProjectHostSetup[]
  yamlHooks?: OrcaHooks | null
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
  onSetupDecisionTouched: () => void
}

export function AutomationSetupDecisionField({
  draft,
  repos,
  projectHostSetups,
  yamlHooks,
  onDraftChange,
  onSetupDecisionTouched
}: AutomationSetupDecisionFieldProps): React.JSX.Element | null {
  const t = useTranslate()
  const [advancedOpen, setAdvancedOpen] = React.useState(false)
  const defaultDecision = getVisibleAutomationSetupDecision({
    workspaceMode: draft.workspaceMode,
    repoId: draft.projectId,
    repos,
    projectHostSetups,
    yamlHooks
  })
  if (!defaultDecision) {
    return null
  }
  const checked = (draft.setupDecision ?? defaultDecision) === 'run'
  const label = t(
    'auto.components.automations.AutomationSetupDecisionField.5a7863909c',
    'Run setup for each new workspace'
  )
  return (
    // Keep the advanced setup option behind the New Workspace composer’s disclosure pattern.
    <div className="mt-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setAdvancedOpen((open) => !open)}
        className="-ml-2 text-xs"
      >
        {t('auto.components.automations.AutomationSetupDecisionField.18f000ad4e', 'Advanced')}
        <ChevronDown className={cn('size-4 transition-transform', advancedOpen && 'rotate-180')} />
      </Button>
      <div
        className={cn(
          'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
          advancedOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        )}
        aria-hidden={!advancedOpen}
        inert={!advancedOpen}
      >
        <div className="min-h-0">
          <div
            className={cn(
              'space-y-1 px-1 pt-2 transition-[opacity,transform] duration-150 ease-out',
              advancedOpen
                ? 'translate-y-0 opacity-100 delay-200'
                : '-translate-y-1 opacity-0 delay-0'
            )}
          >
            <label className="group flex items-center gap-2 text-xs text-foreground">
              <span
                className={cn(
                  'flex size-4 items-center justify-center rounded-[3px] border shadow-sm transition',
                  checked
                    ? 'border-emerald-500/60 bg-emerald-500 text-white'
                    : 'border-foreground/20 bg-background dark:border-white/20 dark:bg-muted/10'
                )}
              >
                <Check
                  className={cn('size-3 transition-opacity', checked ? 'opacity-100' : 'opacity-0')}
                />
              </span>
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => {
                  onSetupDecisionTouched()
                  onDraftChange((current) => ({
                    ...current,
                    setupDecision: event.target.checked ? 'run' : 'skip'
                  }))
                }}
                className="sr-only"
              />
              <span>{label}</span>
            </label>
            <p className="pl-6 text-xs text-muted-foreground">
              {t(
                'auto.components.automations.AutomationSetupDecisionField.874b72195b',
                "When this automation creates a workspace, prepare it the same way creating a worktree by hand does — run the project's setup and open its terminal tabs."
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
