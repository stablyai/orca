import { skillPlanHasDetails } from '@/lib/skills/presentation/skill-freshness-display-status'
import { SkillSetupRow } from './SkillSetupRow'
import { bundledSkillSetupActionLabel } from './bundled-skill-setup-copy'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { buildAgentFeatureSkillInstallCommand } from '@/lib/skills/installation/agent-feature-install-commands'
import { buildSkillCommandForRuntime } from '../../../lib/skills/runtime/skill-runtime-command'
import { WslAgentSkillSetupPanel } from './WslAgentSkillSetupPanel'
import { useCallback, useMemo, useRef, useState } from 'react'
import { Download, Loader2, RefreshCw } from 'lucide-react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { IntegrationStatusPill } from '../../integrations/presentation/integration-status-pill'
import {
  SkillPlanStatusPill,
  SkillUnsupportedStatusPill
} from '../freshness/SkillFreshnessStatusPill'
import { AgentSkillRemoveButton, AgentSkillRemoveStatus } from './AgentSkillRemoveControls'
import { BundledSkillInstallStatus } from './BundledSkillInstallStatus'
import { BundledSkillReplaceHint } from './BundledSkillReplaceHint'
import type { AgentSkillSetupPanelProps } from './agent-skill-setup-panel-props'
import { Button } from '../../ui/button'
import {
  bundledSkillInstallNeedsAttention,
  useBundledSkillInstall
} from '@/hooks/skills/installation/use-bundled-skill-install'
import { useBundledSkillRemove } from '@/hooks/skills/installation/use-bundled-skill-remove'
import {
  recheckSurfacesAfterAgentSkillInstall,
  syncSurfacesAfterAgentSkillRecheck
} from './agent-skill-recheck-surface-sync'
import { useBundledSkillInstallAction } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

async function runPreparedInstall(
  onBeforeInstall: (() => void | Promise<void>) | undefined,
  runInstall: () => Promise<unknown>,
  onSettled: () => void
): Promise<void> {
  try {
    await onBeforeInstall?.()
    await runInstall()
  } catch {
    // Ignore cancelled pre-install hooks.
  } finally {
    onSettled()
  }
}

function BundledAgentSkillSetupPanel({
  title,
  description,
  skillNames,
  target,
  installedSkillNames,
  installed,
  loading,
  error,
  installDisabled = false,
  leading,
  icon,
  variant = 'card',
  className,
  hideHeader = false,
  onBeforeInstall,
  showInstallWhenInstalled = true,
  showRecheckWhenInstalled = true,
  showRemoveWhenInstalled = true,
  removeDescription,
  installLabel,
  installedInstallLabel,
  installVariant = 'outline',
  actionHint,
  footer,
  onRecheck,
  freshnessSkillName
}: AgentSkillSetupPanelProps): React.JSX.Element {
  const checklist = variant === 'checklist'
  const isRow = variant === 'row' || checklist
  const t = useTranslate()
  const resolvedInstallLabel =
    installLabel ?? t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install')
  const resolvedInstalledInstallLabel =
    installedInstallLabel ??
    t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update')
  const recheckAfterInstall = useCallback(
    () => recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName),
    [freshnessSkillName, onRecheck]
  )
  const skillInstall = useBundledSkillInstall({ onFinished: recheckAfterInstall, target })
  const { state, ready, install, retry: retryLastInstall, reset: resetInstallState } = skillInstall
  const mountedRef = useMountedRef()
  const [preparingInstall, setPreparingInstall] = useState(false)
  const preparingInstallRef = useRef(false)
  const installing = preparingInstall || state.kind === 'installing'
  const activeSkillNames = installed ? (installedSkillNames ?? skillNames) : skillNames
  const removableSkillNames = useMemo(
    () => (installedSkillNames ? [...skillNames, ...installedSkillNames] : skillNames),
    [installedSkillNames, skillNames]
  )
  const action = useBundledSkillInstallAction(activeSkillNames, {
    enabled: true,
    refreshKey: state.kind,
    target
  })
  const effectivelyInstalled = installed || action.kind === 'none'
  const unsupported = action.kind === 'unsupported' ? action.reason : undefined
  const handleRemoved = useCallback(() => {
    resetInstallState()
    recheckAfterInstall()
  }, [recheckAfterInstall, resetInstallState])
  const skillRemove = useBundledSkillRemove({
    title,
    skillNames: removableSkillNames,
    enabled: showRemoveWhenInstalled && effectivelyInstalled && !unsupported,
    target,
    removeDescription,
    onRemoved: handleRemoved
  })
  const removing = skillRemove.removing
  const showRemove =
    showRemoveWhenInstalled && effectivelyInstalled && skillRemove.supported && !unsupported
  const failed =
    !unsupported && (bundledSkillInstallNeedsAttention(state) || action.kind === 'attention')
  const installedButton: 'update' | 'replace' | null =
    action.kind === 'run' ? 'update' : action.kind === 'replace' ? 'replace' : null

  const plan = 'plan' in action ? action.plan : undefined
  const freshnessPill = unsupported ? (
    <SkillUnsupportedStatusPill reason={unsupported} />
  ) : action.kind === 'loading' || action.kind === 'unknown' ? (
    <IntegrationStatusPill tone={action.kind === 'loading' ? 'neutral' : 'attention'}>
      {action.kind === 'loading'
        ? t('auto.components.skills.SkillFreshnessStatusPill.checking', 'Checking...')
        : t('auto.components.skills.SkillFreshnessStatusPill.checkFailed', 'Check failed')}
    </IntegrationStatusPill>
  ) : (
    <SkillPlanStatusPill
      skillName={freshnessSkillName ?? activeSkillNames[0]}
      plan={plan ?? null}
      target={target}
      installed={effectivelyInstalled}
    />
  )

  const installBlocked = installDisabled || installing || removing || !ready
  const runGuardedInstall = (run: () => Promise<unknown>): void => {
    if (installBlocked || preparingInstallRef.current) {
      return
    }
    preparingInstallRef.current = true
    setPreparingInstall(true)
    skillRemove.dismissResult()
    void runPreparedInstall(onBeforeInstall, run, () => {
      preparingInstallRef.current = false
      if (mountedRef.current) {
        setPreparingInstall(false)
      }
    })
  }
  const startInstall = (): void =>
    runGuardedInstall(() =>
      install(activeSkillNames, action.kind === 'replace' ? action.paths : undefined)
    )

  const actionRow = (
    <div className={cn('flex flex-wrap items-center gap-2', isRow ? 'shrink-0' : 'mt-3')}>
      {action.kind !== 'none' &&
      action.kind !== 'unknown' &&
      !unsupported &&
      (!installed || (showInstallWhenInstalled && installedButton)) &&
      !failed ? (
        <BundledSkillReplaceHint
          action={action}
          replacing={!installing && installedButton === 'replace'}
        >
          <Button
            type="button"
            variant={installVariant}
            size="sm"
            onClick={startInstall}
            disabled={installBlocked || action.kind === 'loading'}
          >
            {installing ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            {installing
              ? t('auto.components.settings.AgentSkillSetupPanel.installing', 'Installing...')
              : installedButton === 'replace'
                ? t(
                    'auto.components.settings.AgentSkillSetupPanel.replaceWithOrcaCopy',
                    'Replace with Orca’s'
                  )
                : action.kind === 'run' && action.changes
                  ? bundledSkillSetupActionLabel(action.changes, t)
                  : installed
                    ? resolvedInstalledInstallLabel
                    : resolvedInstallLabel}
          </Button>
        </BundledSkillReplaceHint>
      ) : null}
      {!installed || showRecheckWhenInstalled ? (
        <Button
          type="button"
          variant={checklist ? 'outline' : 'ghost'}
          size="sm"
          className="gap-1.5"
          onClick={() => {
            void Promise.resolve(onRecheck()).then(() => {
              syncSurfacesAfterAgentSkillRecheck(freshnessSkillName)
            })
          }}
          disabled={loading || removing}
        >
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          {t('auto.components.settings.AgentSkillSetupPanel.c689392435', 'Re-check')}
        </Button>
      ) : null}
      {showRemove ? (
        <AgentSkillRemoveButton
          removing={removing}
          disabled={installDisabled || installing || loading}
          onClick={() => {
            if (!preparingInstallRef.current && !installing) {
              void skillRemove.remove()
            }
          }}
        />
      ) : null}
      {ready ? null : (
        <p className="basis-full text-[12px] leading-snug text-muted-foreground">
          {t(
            'auto.components.settings.AgentSkillSetupPanel.hostUnavailable',
            "Orca can't install skills on this workspace's machine yet."
          )}
        </p>
      )}
    </div>
  )

  // A footer render prop can return nothing; skip the ruled block so it leaves no empty band.
  const footerContent =
    typeof footer === 'function' ? footer('plan' in action ? action.plan : undefined) : footer
  const statusBlocks = (
    <>
      <BundledSkillInstallStatus
        install={{ state, retry: () => runGuardedInstall(retryLastInstall) }}
        retryDisabled={installBlocked}
        unsupported={unsupported}
        attention={
          action.kind === 'attention'
            ? { retry: startInstall, message: action.attentionMessage }
            : undefined
        }
        className="mt-2"
      />
      <AgentSkillRemoveStatus
        result={skillRemove.result}
        onDismiss={skillRemove.dismissResult}
        className="mt-2"
      />
    </>
  )

  if (isRow) {
    return (
      <SkillSetupRow
        checklist={checklist}
        title={title}
        description={description}
        actions={actionRow}
        error={error}
        className={className}
      >
        {unsupported ||
        action.kind === 'unknown' ||
        action.kind === 'loading' ||
        skillPlanHasDetails(plan ?? null, freshnessSkillName ?? activeSkillNames[0]) ? (
          <div className="mt-1">{freshnessPill}</div>
        ) : null}
        {statusBlocks}
        {actionHint}
        {footerContent}
      </SkillSetupRow>
    )
  }

  return (
    <div
      className={cn(
        'min-w-0',
        variant === 'card' ? 'rounded-xl border border-border bg-muted/20' : null,
        className
      )}
    >
      <div className={variant === 'card' ? 'p-5' : 'pt-1.5'}>
        {hideHeader ? (
          <>
            {error ? <p className="text-[12px] text-destructive wrap-anywhere">{error}</p> : null}
            {/* hideHeader drops the title row; keep freshness so guided hubs still surface updates. */}
            {(effectivelyInstalled ||
              unsupported ||
              action.kind === 'loading' ||
              action.kind === 'unknown') &&
            !failed ? (
              <div className="mb-2">{freshnessPill}</div>
            ) : null}
          </>
        ) : (
          <div className="flex items-center gap-4">
            {typeof leading === 'function'
              ? leading(effectivelyInstalled && action.kind === 'none' && !failed)
              : leading}
            {icon ? (
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground">
                {icon}
              </div>
            ) : null}
            <div className="min-w-0 flex-1 self-center">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="text-[15px] font-semibold leading-tight text-foreground">{title}</h3>
                {unsupported || action.kind === 'loading' || action.kind === 'unknown' ? (
                  freshnessPill
                ) : failed ? (
                  <IntegrationStatusPill tone="attention">
                    {t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')}
                  </IntegrationStatusPill>
                ) : loading && !installed ? (
                  <IntegrationStatusPill tone="neutral">
                    {t('auto.components.settings.AgentSkillSetupPanel.68a468752e', 'Checking...')}
                  </IntegrationStatusPill>
                ) : effectivelyInstalled ? (
                  freshnessPill
                ) : (
                  <IntegrationStatusPill tone="attention">
                    {t('auto.components.settings.AgentSkillSetupPanel.5289300939', 'Not installed')}
                  </IntegrationStatusPill>
                )}
              </div>
              {error ? (
                <p className="mt-1 text-[12px] text-destructive wrap-anywhere">{error}</p>
              ) : null}
            </div>
          </div>
        )}
        <div className={cn('max-w-none', hideHeader ? null : 'mt-3')}>
          {description != null ? (
            <p className="text-[13px] leading-snug text-muted-foreground">{description}</p>
          ) : null}
          {actionRow}
          {hideHeader && action.kind === 'none' && state.kind === 'idle' ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {t('auto.components.skills.skillPlanOpCopy.installed', 'Installed')}
            </p>
          ) : null}
          {statusBlocks}
          {actionHint ? <div className="mt-2">{actionHint}</div> : null}
        </div>
        {footerContent ? (
          <div className="mt-5 border-t border-border/60 pt-5">{footerContent}</div>
        ) : null}
      </div>
    </div>
  )
}

export function AgentSkillSetupPanel(props: AgentSkillSetupPanelProps): React.JSX.Element {
  const activeRuntime = useActiveProjectSkillRuntime()
  const runtime =
    props.terminalRuntime ?? (props.target === undefined ? activeRuntime.agentRuntime : undefined)
  // COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
  if (runtime?.runtime === 'wsl') {
    return (
      <WslAgentSkillSetupPanel
        {...props}
        skillNames={
          props.installedSkillNames
            ? [...props.skillNames, ...props.installedSkillNames]
            : props.skillNames
        }
        leading={
          typeof props.leading === 'function' ? props.leading(props.installed) : props.leading
        }
        footer={typeof props.footer === 'function' ? props.footer(undefined) : props.footer}
        command={buildSkillCommandForRuntime(
          buildAgentFeatureSkillInstallCommand(props.skillNames),
          runtime
        )}
        installedCommand={
          props.installedSkillNames
            ? buildSkillCommandForRuntime(
                buildAgentFeatureSkillInstallCommand(props.installedSkillNames),
                runtime
              )
            : undefined
        }
        terminalTitle={props.title}
        terminalAriaLabel={props.title}
        terminalWorktreeId={`wsl-agent-skill-setup-${props.skillNames.join('-')}`}
        terminalRuntime={runtime}
        terminalShellOverride="powershell.exe"
        installDisabled={
          props.installDisabled ||
          (props.terminalRuntime === undefined && Boolean(activeRuntime.installDisabledReason))
        }
        onBeforeOpenTerminal={props.onBeforeInstall}
      />
    )
  }
  return <BundledAgentSkillSetupPanel {...props} />
}
