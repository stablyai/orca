import { skillPlanHasDetails } from '@/lib/skills/presentation/skill-freshness-display-status'
import { SkillSetupRow } from './SkillSetupRow'
import { SkillSetupCardHeader } from './SkillSetupCardHeader'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { buildAgentFeatureSkillInstallCommand } from '@/lib/skills/installation/agent-feature-install-commands'
import { buildSkillCommandForRuntime } from '../../../lib/skills/runtime/skill-runtime-command'
import { WslAgentSkillSetupPanel } from './WslAgentSkillSetupPanel'
import { useCallback, useMemo } from 'react'
import { BundledSkillInstallButton } from './BundledSkillInstallButton'
import { BundledSkillInstallStatus } from './BundledSkillInstallStatus'
import { BundledSkillSetupActions } from './BundledSkillSetupActions'
import { bundledSkillFreshnessPill, bundledSkillSetupPill } from './bundled-skill-setup-pills'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import type { AgentSkillSetupPanelProps } from './agent-skill-setup-panel-props'
import {
  bundledSkillInstallNeedsAttention,
  useBundledSkillInstall
} from '@/hooks/skills/installation/use-bundled-skill-install'
import { recheckSurfacesAfterAgentSkillInstall } from './agent-skill-recheck-surface-sync'
import { useBundledSkillInstallAction } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

function BundledAgentSkillSetupPanel({
  title,
  description,
  skillNames,
  target,
  installTarget,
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
  installLabel,
  installVariant = 'outline',
  footer,
  onRecheck,
  freshnessSkillName
}: AgentSkillSetupPanelProps & { installTarget: BundledSkillTarget | null }): React.JSX.Element {
  const checklist = variant === 'checklist'
  const isRow = variant === 'row' || checklist
  const t = useTranslate()
  const resolvedInstallLabel =
    installLabel ?? t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install')
  const recheckAfterInstall = useCallback(
    () => recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName),
    [freshnessSkillName, onRecheck]
  )
  const skillInstall = useBundledSkillInstall({
    onFinished: recheckAfterInstall,
    target: installTarget
  })
  const { state, ready, install } = skillInstall
  const installing = state.kind === 'installing'
  const activeSkillNames = installed ? (installedSkillNames ?? skillNames) : skillNames
  const action = useBundledSkillInstallAction(activeSkillNames, {
    enabled: true,
    refreshKey: state.kind,
    target: installTarget
  })
  const plan = 'plan' in action ? action.plan : undefined
  const unsupported = action.kind === 'unsupported' ? action.reason : undefined
  const planMissing = Boolean(unsupported || action.kind === 'loading' || action.kind === 'unknown')
  const effectivelyInstalled = installed || action.kind === 'none'
  const failed =
    !unsupported && (bundledSkillInstallNeedsAttention(state) || action.kind === 'attention')
  // Memoized, so a redraw that keeps the pills doesn't call the header's `leading` again.
  const freshnessPill = useMemo(
    () =>
      bundledSkillFreshnessPill(
        {
          actionKind: action.kind,
          unsupported,
          plan,
          skillNames: activeSkillNames,
          effectivelyInstalled,
          freshnessSkillName,
          target
        },
        t
      ),
    [
      action.kind,
      activeSkillNames,
      effectivelyInstalled,
      freshnessSkillName,
      plan,
      t,
      target,
      unsupported
    ]
  )
  const statusPill = useMemo(
    () =>
      bundledSkillSetupPill(
        { freshnessPill, planMissing, failed, loading, installed, effectivelyInstalled },
        t
      ),
    [effectivelyInstalled, failed, freshnessPill, installed, loading, planMissing, t]
  )
  const showInstall =
    action.kind !== 'none' &&
    action.kind !== 'unknown' &&
    !unsupported &&
    !failed &&
    (!installed ||
      (showInstallWhenInstalled && (action.kind === 'run' || action.kind === 'replace')))

  const startInstall = (): void => {
    if (installing) {
      return
    }
    if (action.kind === 'replace') {
      const setup = onBeforeInstall ? { run: onBeforeInstall } : undefined
      void install(activeSkillNames, action.paths, setup)
      return
    }
    void (async () => {
      try {
        await onBeforeInstall?.()
      } catch {
        return
      }
      await install(activeSkillNames)
    })()
  }

  const actionRow = (
    <BundledSkillSetupActions
      installButton={
        showInstall ? (
          <BundledSkillInstallButton
            action={action}
            installing={installing}
            installed={installed}
            ready={ready}
            disabled={installDisabled}
            installLabel={resolvedInstallLabel}
            size="sm"
            variant={installVariant}
            onInstall={startInstall}
          />
        ) : null
      }
      isRow={isRow}
      checklist={checklist}
      ready={ready}
      showRecheck={!installed || showRecheckWhenInstalled}
      loading={loading}
      onRecheck={onRecheck}
      freshnessSkillName={freshnessSkillName}
    />
  )
  const installStatus = (
    <BundledSkillInstallStatus
      install={skillInstall}
      unsupported={unsupported}
      attention={
        action.kind === 'attention'
          ? { retry: startInstall, message: action.attentionMessage }
          : undefined
      }
      className="mt-2"
    />
  )

  // A footer render prop can return nothing; skip the ruled block so it leaves no empty band.
  const footerContent =
    typeof footer === 'function' ? footer('plan' in action ? action.plan : undefined) : footer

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
        {planMissing ||
        skillPlanHasDetails(plan ?? null, freshnessSkillName ?? activeSkillNames[0]) ? (
          <div className="mt-1">{freshnessPill}</div>
        ) : null}
        {installStatus}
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
            {(effectivelyInstalled || planMissing) && !failed ? (
              <div className="mb-2">{freshnessPill}</div>
            ) : null}
          </>
        ) : (
          <SkillSetupCardHeader
            leading={
              typeof leading === 'function'
                ? leading(effectivelyInstalled && action.kind === 'none' && !failed)
                : leading
            }
            icon={icon}
            title={title}
            status={statusPill}
            error={error}
          />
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
          {installStatus}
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
  const installTarget = props.target === undefined ? activeRuntime.bundledSkillTarget : props.target
  return <BundledAgentSkillSetupPanel {...props} installTarget={installTarget} />
}
