import { SkillSetupRow } from './SkillSetupRow'
// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { useCallback, useMemo, useRef, useState } from 'react'
import { Loader2, RefreshCw, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { IntegrationStatusPill } from '../../integrations/presentation/integration-status-pill'
import { SkillFreshnessStatusPill } from '../freshness/SkillFreshnessStatusPill'
import { AgentSkillRemoveButton, AgentSkillRemoveStatus } from './AgentSkillRemoveControls'
import { AgentSkillSetupFailureNotice } from './AgentSkillSetupFailureNotice'
import { useWslSkillPrerequisiteNotice } from './use-wsl-skill-prerequisite-notice'
import { WslAgentSkillSetupTerminal } from './WslAgentSkillSetupTerminal'
import {
  createTerminalSnapshot,
  type SkillTerminalSnapshot
} from '@/components/skills/setup/skill-terminal-snapshot'
import type { WslAgentSkillSetupPanelProps } from './wsl-agent-skill-setup-panel-props'
import { Button } from '../../ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useBundledSkillRemove } from '@/hooks/skills/installation/use-bundled-skill-remove'
import { getSkillDiscoveryTargetForRuntime } from '@/lib/skills/runtime/skill-runtime-command'
import {
  recheckSurfacesAfterAgentSkillInstall,
  syncSurfacesAfterAgentSkillRecheck
} from './agent-skill-recheck-surface-sync'
import { isOrcaCliAvailableOnPath } from '@/lib/skills/installation/agent-skill-cli-prerequisite'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

function omitRuntimeKey(current: Record<string, number>, key: string): Record<string, number> {
  if (!(key in current)) {
    return current
  }
  const { [key]: _removed, ...rest } = current
  return rest
}

export function WslAgentSkillSetupPanel({
  title,
  description,
  command,
  installedCommand,
  skillNames,
  terminalTitle,
  terminalAriaLabel,
  terminalWorktreeId,
  installed,
  loading,
  error,
  installDisabled = false,
  terminalHeightPx,
  terminalShellOverride: shellOverride,
  terminalRuntime: runtime,
  leading,
  icon,
  variant = 'card',
  className,
  hideHeader = false,
  preInstallNotice,
  getPrerequisiteStatus,
  isPrerequisiteAvailable = isOrcaCliAvailableOnPath,
  onBeforeOpenTerminal,
  showInstallWhenInstalled = true,
  showRecheckWhenInstalled = true,
  showRemoveWhenInstalled = true,
  removeDescription,
  installLabel,
  installedInstallLabel,
  installVariant = 'outline',
  actionHint,
  openingHint,
  footer,
  onRecheck,
  freshnessSkillName
}: WslAgentSkillSetupPanelProps): React.JSX.Element {
  const checklist = variant === 'checklist'
  const isRow = variant === 'row' || checklist
  const t = useTranslate()
  const resolvedInstallLabel =
    installLabel ?? t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install')
  const resolvedInstalledInstallLabel =
    installedInstallLabel ??
    t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update')
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [terminalSnapshot, setTerminalSnapshot] = useState<SkillTerminalSnapshot | null>(null)
  const [terminalAttempt, setTerminalAttempt] = useState(0)
  const [terminalOpening, setTerminalOpening] = useState(false)
  const runtimeKey = runtime ? `${runtime.runtime}:${runtime.wslDistro ?? ''}` : 'default'
  const [setupAttemptRunning, setSetupAttemptRunning] = useState(false)
  const [failedByRuntime, setFailedByRuntime] = useState<Record<string, number>>({})
  const setupCommandFailedCode = failedByRuntime[runtimeKey] ?? null
  const setupAttemptRuntimeKeyRef = useRef<string | null>(null)
  const mountedRef = useMountedRef()
  const { visible: preInstallNoticeVisible, refresh: refreshPreInstallNotice } =
    useWslSkillPrerequisiteNotice({
      enabled: Boolean(preInstallNotice),
      initiallyVisible: Boolean(preInstallNotice && !installed),
      getPrerequisiteStatus,
      isPrerequisiteAvailable
    })
  const activeCommand = installed ? (installedCommand ?? command) : command
  // Pin open terminals to click-time command/runtime because command changes trigger auto-insertion.
  const openTerminalCommand = terminalSnapshot?.copiedCommand ?? activeCommand
  const wslDiscoveryTarget = useMemo(
    () => (runtime ? getSkillDiscoveryTargetForRuntime(runtime) : undefined),
    [runtime]
  )
  const handleRemoved = useCallback(() => {
    if (mountedRef.current) {
      setFailedByRuntime((current) => omitRuntimeKey(current, runtimeKey))
    }
    recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName)
  }, [freshnessSkillName, mountedRef, onRecheck, runtimeKey])
  const skillRemove = useBundledSkillRemove({
    title,
    skillNames: skillNames ?? [],
    enabled: Boolean(showRemoveWhenInstalled && installed && skillNames?.length),
    discoveryTarget: wslDiscoveryTarget,
    removeDescription,
    onRemoved: handleRemoved
  })
  const removing = skillRemove.removing
  const showRemove =
    showRemoveWhenInstalled && installed && Boolean(skillNames?.length) && skillRemove.supported

  const openSetupTerminal = (): void => {
    if (terminalOpening || setupAttemptRunning || removing) {
      return
    }
    const attemptRuntimeKey = runtimeKey
    skillRemove.dismissResult()
    const nextSnapshot = createTerminalSnapshot(activeCommand, shellOverride, runtime)
    setTerminalOpening(true)
    if (setupCommandFailedCode !== null) {
      setTerminalOpen(false)
    }
    void (async () => {
      let shouldOpenTerminal = false
      try {
        await onBeforeOpenTerminal?.()
        await refreshPreInstallNotice()
        shouldOpenTerminal = true
      } catch {
        shouldOpenTerminal = false
      } finally {
        if (mountedRef.current) {
          setTerminalOpening(false)
          if (shouldOpenTerminal) {
            setTerminalSnapshot(nextSnapshot)
            setTerminalAttempt((attempt) => attempt + 1)
            setTerminalOpen(true)
            setupAttemptRuntimeKeyRef.current = attemptRuntimeKey
            setSetupAttemptRunning(true)
          }
        }
      }
    })()
  }

  // Why: PTY exit is the shell's status; OSC 133;D reports the install command.
  const handleSetupCommandFinished = useCallback(
    (bestEffortExitCode: number | null): void => {
      // Nested shells can emit duplicate completion markers in one PTY chunk.
      const attemptKey = setupAttemptRuntimeKeyRef.current
      if (attemptKey === null) {
        return
      }
      setupAttemptRuntimeKeyRef.current = null
      setSetupAttemptRunning(false)
      if (bestEffortExitCode !== null) {
        setFailedByRuntime((current) =>
          bestEffortExitCode === 0
            ? omitRuntimeKey(current, attemptKey)
            : { ...current, [attemptKey]: bestEffortExitCode }
        )
      }
      recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName)
    },
    [freshnessSkillName, onRecheck]
  )

  const handleTerminalExit = useCallback((): void => {
    const shouldRecheck = setupAttemptRuntimeKeyRef.current !== null
    if (mountedRef.current) {
      setupAttemptRuntimeKeyRef.current = null
      setTerminalOpen(false)
      setSetupAttemptRunning(false)
    }
    void (shouldRecheck && recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName))
  }, [freshnessSkillName, mountedRef, onRecheck])

  const copyActiveCommand = async (): Promise<void> => {
    try {
      await window.api.ui.writeClipboardText(openTerminalCommand)
      toast.success(
        t('auto.components.settings.AgentSkillSetupPanel.copiedCommand', 'Copied command.')
      )
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t(
              'auto.components.settings.AgentSkillSetupPanel.failedToCopyCommand',
              'Failed to copy command.'
            )
      )
    }
  }

  const statusPill =
    setupCommandFailedCode !== null ? (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.settings.AgentSkillSetupPanel.setupFailed', 'Setup failed')}
      </IntegrationStatusPill>
    ) : loading && !installed ? (
      <IntegrationStatusPill tone="neutral">
        {t('auto.components.settings.AgentSkillSetupPanel.68a468752e', 'Checking...')}
      </IntegrationStatusPill>
    ) : installed ? (
      freshnessSkillName ? (
        <SkillFreshnessStatusPill skillName={freshnessSkillName} hideCurrent={isRow} />
      ) : (
        <IntegrationStatusPill tone="connected">
          {t('auto.components.settings.AgentSkillSetupPanel.9fcebceb2a', 'Installed')}
        </IntegrationStatusPill>
      )
    ) : (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.settings.AgentSkillSetupPanel.5289300939', 'Not installed')}
      </IntegrationStatusPill>
    )

  const actionRow = (
    <div className={cn('flex flex-wrap items-center gap-2', isRow ? 'shrink-0' : 'mt-3')}>
      {(!installed || showInstallWhenInstalled) && setupCommandFailedCode === null ? (
        <Button
          type="button"
          variant={installVariant}
          size="sm"
          onClick={openSetupTerminal}
          disabled={terminalOpen || installDisabled || terminalOpening || removing}
        >
          {terminalOpening ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Terminal className="size-3.5" />
          )}
          {terminalOpening
            ? t('auto.components.settings.AgentSkillSetupPanel.5f818f12ab', 'Preparing...')
            : installed
              ? resolvedInstalledInstallLabel
              : resolvedInstallLabel}
        </Button>
      ) : null}
      {setupCommandFailedCode !== null || !installed || showRecheckWhenInstalled ? (
        <Button
          type="button"
          variant={checklist ? 'outline' : 'ghost'}
          size="sm"
          className="gap-1.5"
          onClick={() => {
            if (setupCommandFailedCode !== null) {
              openSetupTerminal()
              return
            }
            void Promise.resolve(onRecheck()).then(() => {
              syncSurfacesAfterAgentSkillRecheck(freshnessSkillName)
            })
          }}
          disabled={
            setupCommandFailedCode !== null
              ? installDisabled || terminalOpening || setupAttemptRunning || removing
              : loading || removing
          }
        >
          <RefreshCw className={cn('size-3.5', (loading || terminalOpening) && 'animate-spin')} />
          {setupCommandFailedCode !== null
            ? t('auto.components.settings.AgentSkillSetupPanel.retrySetup', 'Retry')
            : t('auto.components.settings.AgentSkillSetupPanel.c689392435', 'Re-check')}
        </Button>
      ) : null}
      {showRemove ? (
        <AgentSkillRemoveButton
          removing={removing}
          disabled={
            installDisabled || terminalOpen || terminalOpening || setupAttemptRunning || loading
          }
          onClick={() => void skillRemove.remove()}
        />
      ) : null}
      {terminalOpening ? (
        <p className="basis-full text-[12px] leading-snug text-muted-foreground">
          {openingHint ??
            t(
              'auto.components.settings.AgentSkillSetupPanel.4c05b9d7cb',
              'Preparing setup terminal.'
            )}
        </p>
      ) : null}
    </div>
  )

  const cardPadding = terminalOpen ? 'px-5 pt-5 pb-2' : 'px-5 pt-5 pb-5'
  return (
    <div
      className={cn(
        'min-w-0',
        variant === 'card' ? 'rounded-xl border border-border bg-muted/20' : null,
        className
      )}
    >
      <div className={cn(variant === 'card' ? cardPadding : !checklist && 'pt-1.5')}>
        {isRow ? (
          <SkillSetupRow
            checklist={checklist}
            title={
              <span className="flex flex-wrap items-center gap-2">
                <span>{title}</span>
                {statusPill}
              </span>
            }
            description={description}
            actions={actionRow}
            error={error}
          >
            <AgentSkillSetupFailureNotice exitCode={setupCommandFailedCode} />
            <AgentSkillRemoveStatus
              result={skillRemove.result}
              onDismiss={skillRemove.dismissResult}
              className="mt-2"
            />
            {actionHint}
            {!installed && preInstallNotice && preInstallNoticeVisible ? (
              <p className="mt-2 text-settings-detail text-muted-foreground">{preInstallNotice}</p>
            ) : null}
          </SkillSetupRow>
        ) : (
          <>
            {hideHeader ? (
              <>
                {error ? (
                  <p className="text-[12px] text-destructive wrap-anywhere">{error}</p>
                ) : null}
                {/* hideHeader drops the title row; keep freshness so guided hubs still surface updates. */}
                {installed && freshnessSkillName && setupCommandFailedCode === null ? (
                  <div className="mb-2">
                    <SkillFreshnessStatusPill skillName={freshnessSkillName} />
                  </div>
                ) : null}
              </>
            ) : (
              <div className="flex items-center gap-4">
                {leading}
                {icon ? (
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground">
                    {icon}
                  </div>
                ) : null}
                <div className="min-w-0 flex-1 self-center">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <h3 className="text-[15px] font-semibold leading-tight text-foreground">
                      {title}
                    </h3>
                    {statusPill}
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
              <AgentSkillSetupFailureNotice exitCode={setupCommandFailedCode} />
              <AgentSkillRemoveStatus
                result={skillRemove.result}
                onDismiss={skillRemove.dismissResult}
                className="mt-2"
              />
              {actionHint ? <div className="mt-2">{actionHint}</div> : null}
              {!installed && preInstallNotice && preInstallNoticeVisible ? (
                <p className="mt-3 text-[12px] leading-snug text-muted-foreground">
                  {preInstallNotice}
                </p>
              ) : null}
            </div>
          </>
        )}
        {footer ? (
          <div
            className={cn('border-t border-border/60', terminalOpen ? 'mt-2 pt-4' : 'mt-5 pt-5')}
          >
            {footer}
          </div>
        ) : null}
      </div>
      {terminalOpen && terminalSnapshot ? (
        <WslAgentSkillSetupTerminal
          variant={variant}
          command={openTerminalCommand}
          snapshot={terminalSnapshot}
          attempt={terminalAttempt}
          worktreeId={terminalWorktreeId}
          title={terminalTitle}
          ariaLabel={terminalAriaLabel}
          heightPx={terminalHeightPx}
          onCopy={copyActiveCommand}
          onTerminalExit={handleTerminalExit}
          onCommandFinished={handleSetupCommandFinished}
        />
      ) : null}
    </div>
  )
}
