// @protected-copy: shows the setup commands a new workspace will run.
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { SetupConfig } from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import type { SetupDecision } from '#shared/worktree/create-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { Switch } from '@/components/ui/switch'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerSetupFailure } from '../composer/new-workspace-composer-card-props'
import { WorkspaceSetupChoice } from './WorkspaceSetupChoice'
import type { WorkspaceSetupCopy } from './workspace-setup-section-model'

/** The composer's setup row: whether setup runs, and whether the agent waits for it. */
export function ComposerSetupSection({
  setupConfig,
  copy,
  requiresExplicitSetupChoice,
  revealRequest,
  onRevealed,
  resolvedSetupDecision,
  setupDecision,
  onSetupDecisionChange,
  shouldWaitForSetupCheck = false,
  startupPolicy,
  setupFailure = null
}: {
  setupConfig: SetupConfig
  copy: WorkspaceSetupCopy
  requiresExplicitSetupChoice: boolean
  revealRequest?: number
  onRevealed?: () => void
  resolvedSetupDecision: SetupDecision | null
  setupDecision: 'run' | 'skip' | null
  onSetupDecisionChange: (decision: 'run' | 'skip') => void
  shouldWaitForSetupCheck?: boolean
  startupPolicy?: {
    value: SetupAgentStartupPolicy
    onChange: (value: SetupAgentStartupPolicy) => void
    label: string
  }
  setupFailure?: ComposerSetupFailure | null
}): React.JSX.Element {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)

  // Held until a production setup-failure source exists; keep rendered in dev-only fixtures.
  const activeSetupFailure = import.meta.env.DEV ? setupFailure : null
  const showWaitBeforeAgent = Boolean(startupPolicy && resolvedSetupDecision === 'run')
  return (
    <div className="flex flex-col">
      <div className="flex min-h-[38px] flex-col justify-center border-b border-border py-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground">
              {copy.runLabel}
            </span>
            <span className="shrink-0 rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
              {copy.sourceLabel}
            </span>
            {activeSetupFailure ? (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-destructive">
                <span
                  className="size-1.5 shrink-0 rounded-full bg-destructive"
                  aria-hidden="true"
                />
                {t('auto.components.NewWorkspaceComposerCard.setupFailedShort', 'Failed')}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11.5px] font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span>
                {detailsOpen
                  ? t('auto.components.NewWorkspaceComposerCard.hideDetails', 'Hide details')
                  : t('auto.components.NewWorkspaceComposerCard.showDetails', 'Show details')}
              </span>
              <ChevronDown
                className={cn(
                  'size-3 shrink-0 transition-transform motion-reduce:transition-none',
                  detailsOpen && 'rotate-180'
                )}
              />
            </button>
            {!requiresExplicitSetupChoice ? (
              <Switch
                checked={resolvedSetupDecision === 'run'}
                onCheckedChange={() =>
                  onSetupDecisionChange(resolvedSetupDecision === 'run' ? 'skip' : 'run')
                }
                aria-label={copy.runLabel}
              />
            ) : null}
          </div>
        </div>

        <Collapse open={detailsOpen}>
          <div className="pt-2">
            <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-muted/35 p-2.5">
              {activeSetupFailure && activeSetupFailure.exitCode != null ? (
                <div className="font-mono text-[10.5px] font-medium text-destructive">
                  {t(
                    'auto.components.NewWorkspaceComposerCard.setupExitCode',
                    'Exit code {{code}}',
                    {
                      code: activeSetupFailure.exitCode
                    }
                  )}
                </div>
              ) : null}
              <pre className="m-0 max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[11.5px] leading-relaxed text-foreground scrollbar-sleek">
                {setupConfig.command}
              </pre>
              {activeSetupFailure?.errorOutput ? (
                <pre className="m-0 max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-mono text-[11px] leading-snug text-destructive scrollbar-sleek">
                  {activeSetupFailure.errorOutput}
                </pre>
              ) : null}
            </div>
          </div>
        </Collapse>

        {requiresExplicitSetupChoice ? (
          <div className="space-y-1.5 pt-2.5">
            <WorkspaceSetupChoice
              decision={setupDecision}
              onChange={onSetupDecisionChange}
              revealRequest={revealRequest}
              onRevealed={onRevealed}
              runLabel={copy.runButtonLabel}
              skipLabel={copy.skipButtonLabel}
            />
            {!setupDecision ? (
              <div className="text-xs text-muted-foreground">
                {shouldWaitForSetupCheck ? copy.checking : copy.help}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <Collapse open={showWaitBeforeAgent}>
        {startupPolicy ? (
          <div className="flex min-h-[38px] items-center justify-between gap-3 border-b border-border py-1">
            <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
              {startupPolicy.label}
            </span>
            <Switch
              checked={startupPolicy.value === 'wait-for-setup'}
              onCheckedChange={() =>
                startupPolicy.onChange(
                  startupPolicy.value === 'wait-for-setup' ? 'start-immediately' : 'wait-for-setup'
                )
              }
              aria-label={startupPolicy.label}
            />
          </div>
        ) : null}
      </Collapse>
    </div>
  )
}
