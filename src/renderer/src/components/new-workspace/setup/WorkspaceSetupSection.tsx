import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { SetupConfig } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import type { SetupAgentStartupPolicy } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerSetupFailure } from '../composer/new-workspace-composer-card-props'
import { SetupCommandPreview } from './SetupCommandPreview'
import { WorkspaceSetupChoice } from './WorkspaceSetupChoice'
import type { WorkspaceSetupCopy } from './workspace-setup-section-model'

function renderSetupDescription(text: string): ReactNode {
  return <div className="text-xs text-muted-foreground">{text}</div>
}

export function WorkspaceSetupSection({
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
  unavailable,
  renderDescription = renderSetupDescription,
  layout = 'default',
  setupFailure = null
}: {
  setupConfig: SetupConfig | null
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
  unavailable?: { message: string; retryLabel: string; checking: boolean; retry: () => void }
  renderDescription?: (text: string) => ReactNode
  layout?: 'default' | 'compact'
  setupFailure?: ComposerSetupFailure | null
}): React.JSX.Element {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)

  if (layout === 'compact') {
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
              {setupConfig ? (
                <span className="shrink-0 rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
                  {copy.sourceLabel}
                </span>
              ) : null}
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
              {setupConfig ? (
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
              ) : null}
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

          <Collapse open={Boolean(detailsOpen && setupConfig)}>
            <div className="pt-2">
              {setupConfig ? (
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
              ) : null}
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
                disabled={Boolean(unavailable)}
              />
              {!setupDecision
                ? renderDescription(shouldWaitForSetupCheck ? copy.checking : copy.help)
                : null}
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
                    startupPolicy.value === 'wait-for-setup'
                      ? 'start-immediately'
                      : 'wait-for-setup'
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

  return (
    <div className="space-y-2">
      {setupConfig ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-medium text-muted-foreground">{copy.configLabel}</label>
            <span className="rounded border border-border/50 bg-muted/30 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {copy.sourceLabel}
            </span>
          </div>
          <SetupCommandPreview setupConfig={setupConfig} />
        </>
      ) : null}
      {unavailable ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{unavailable.message}</p>
          <Button variant="outline" disabled={unavailable.checking} onClick={unavailable.retry}>
            {unavailable.retryLabel}
          </Button>
        </div>
      ) : null}
      {!requiresExplicitSetupChoice || startupPolicy ? (
        <div className="rounded-md border border-border/60 bg-muted/25">
          {requiresExplicitSetupChoice ? null : (
            <div className="flex items-center justify-between gap-3 p-3">
              <span className="text-xs font-medium text-foreground">{copy.runLabel}</span>
              <Switch
                checked={resolvedSetupDecision === 'run'}
                onCheckedChange={() =>
                  onSetupDecisionChange(resolvedSetupDecision === 'run' ? 'skip' : 'run')
                }
                aria-label={copy.runLabel}
              />
            </div>
          )}
          {startupPolicy ? (
            <div className="flex items-start justify-between gap-3 p-3">
              <span className={cn('min-w-0', resolvedSetupDecision === 'run' ? '' : 'opacity-50')}>
                <span className="block text-xs font-medium text-foreground">
                  {startupPolicy.label}
                </span>
              </span>
              <Switch
                checked={startupPolicy.value === 'wait-for-setup'}
                disabled={resolvedSetupDecision !== 'run'}
                onCheckedChange={() =>
                  startupPolicy.onChange(
                    startupPolicy.value === 'wait-for-setup'
                      ? 'start-immediately'
                      : 'wait-for-setup'
                  )
                }
                aria-label={startupPolicy.label}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {requiresExplicitSetupChoice ? (
        <div className="space-y-2">
          {setupConfig ? (
            <div className="text-[11px] font-medium text-muted-foreground">{copy.askLabel}</div>
          ) : null}
          <WorkspaceSetupChoice
            decision={setupDecision}
            onChange={onSetupDecisionChange}
            revealRequest={revealRequest}
            onRevealed={onRevealed}
            runLabel={copy.runButtonLabel}
            skipLabel={copy.skipButtonLabel}
            disabled={Boolean(unavailable)}
          />
          {!setupDecision
            ? renderDescription(shouldWaitForSetupCheck ? copy.checking : copy.help)
            : null}
        </div>
      ) : null}
    </div>
  )
}
