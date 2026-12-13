import { SkillSetupCommand } from './SkillSetupCommand'
import { SkillSetupRow } from './SkillSetupRow'
// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { IntegrationStatusPill } from '../../integrations/presentation/integration-status-pill'
import { SkillFreshnessStatusPill, skillStatusPill } from '../freshness/SkillFreshnessStatusPill'
import { OnboardingInlineCommandTerminal } from '../../onboarding/OnboardingInlineCommandTerminal'
import { AgentSkillSetupFailureNotice } from './AgentSkillSetupFailureNotice'
import { createTerminalSnapshot, type SkillTerminalSnapshot } from './skill-terminal-snapshot'
import type { WslAgentSkillSetupPanelProps } from './wsl-agent-skill-setup-panel-props'
import { Button } from '../../ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  recheckSurfacesAfterAgentSkillInstall,
  syncSurfacesAfterAgentSkillRecheck
} from './agent-skill-recheck-surface-sync'
import { isOrcaCliAvailableOnPath } from '@/lib/skills/installation/agent-skill-cli-prerequisite'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export function WslAgentSkillSetupPanel({
  title,
  description,
  command,
  installedCommand,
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
  wslCliStatus,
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
  installLabel,
  installedInstallLabel,
  installVariant = 'outline',
  actionHint,
  openingHint,
  footer,
  onRecheck,
  freshnessSkillName
}: WslAgentSkillSetupPanelProps): React.JSX.Element {
  const t = useTranslate()
  const resolvedInstallLabel =
    wslCliStatus === 'check-failed'
      ? t('bots.lark.setup.manualShort', 'Set up manually')
      : (installLabel ?? t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install'))
  const resolvedInstalledInstallLabel =
    installedInstallLabel ??
    (wslCliStatus === 'unknown'
      ? t('auto.components.skills.managedInstall.reinstall', 'Reinstall')
      : t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update'))
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [terminalSnapshot, setTerminalSnapshot] = useState<SkillTerminalSnapshot | null>(null)
  const [terminalAttempt, setTerminalAttempt] = useState(0)
  const [terminalOpening, setTerminalOpening] = useState(false)
  const [setupAttemptRunning, setSetupAttemptRunning] = useState(false)
  const [setupCommandFailedCode, setSetupCommandFailedCode] = useState<number | null>(null)
  const setupAttemptRunningRef = useRef(false)
  const [preInstallNoticeVisible, setPreInstallNoticeVisible] = useState(
    Boolean(preInstallNotice && !installed)
  )
  const mountedRef = useMountedRef()
  const readPrerequisiteStatus = useCallback(
    () => (getPrerequisiteStatus ?? window.api.cli.getInstallStatus)(),
    [getPrerequisiteStatus]
  )
  const activeCommand = installed ? (installedCommand ?? command) : command
  // Pin open terminals to click-time command/runtime because command changes trigger auto-insertion.
  const openTerminalCommand = terminalSnapshot?.copiedCommand ?? activeCommand

  const openSetupTerminal = (): void => {
    if (terminalOpening || setupAttemptRunning) {
      return
    }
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
            setupAttemptRunningRef.current = true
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
      if (!setupAttemptRunningRef.current) {
        return
      }
      setupAttemptRunningRef.current = false
      setSetupAttemptRunning(false)
      if (bestEffortExitCode !== null) {
        setSetupCommandFailedCode(bestEffortExitCode === 0 ? null : bestEffortExitCode)
      }
      recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName)
    },
    [freshnessSkillName, onRecheck]
  )

  const handleTerminalExit = useCallback((): void => {
    const shouldRecheck = setupAttemptRunningRef.current
    if (mountedRef.current) {
      setupAttemptRunningRef.current = false
      setTerminalOpen(false)
      setSetupAttemptRunning(false)
    }
    void (shouldRecheck && recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName))
  }, [freshnessSkillName, mountedRef, onRecheck])

  useEffect(() => {
    if (!preInstallNotice) {
      setPreInstallNoticeVisible(false)
      return
    }

    let canceled = false
    const refreshCliNotice = async (): Promise<void> => {
      try {
        const status = await readPrerequisiteStatus()
        if (!canceled) {
          setPreInstallNoticeVisible(!isPrerequisiteAvailable(status))
        }
      } catch {
        if (!canceled) {
          setPreInstallNoticeVisible(true)
        }
      }
    }

    void refreshCliNotice()
    window.addEventListener('focus', refreshCliNotice)
    return () => {
      canceled = true
      window.removeEventListener('focus', refreshCliNotice)
    }
  }, [isPrerequisiteAvailable, preInstallNotice, readPrerequisiteStatus])

  const refreshPreInstallNotice = async (): Promise<void> => {
    if (!preInstallNotice) {
      return
    }
    try {
      const status = await readPrerequisiteStatus()
      if (mountedRef.current) {
        setPreInstallNoticeVisible(!isPrerequisiteAvailable(status))
      }
    } catch {
      if (mountedRef.current) {
        setPreInstallNoticeVisible(true)
      }
    }
  }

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
    ) : wslCliStatus === 'checking' || (loading && !installed) ? (
      <IntegrationStatusPill tone="neutral">
        {t('auto.components.settings.AgentSkillSetupPanel.68a468752e', 'Checking...')}
      </IntegrationStatusPill>
    ) : wslCliStatus && wslCliStatus !== 'unknown' ? (
      skillStatusPill(wslCliStatus, t)
    ) : installed && freshnessSkillName ? (
      <SkillFreshnessStatusPill skillName={freshnessSkillName} hideCurrent={variant === 'row'} />
    ) : installed ? (
      <IntegrationStatusPill tone="connected">
        {t('auto.components.settings.AgentSkillSetupPanel.9fcebceb2a', 'Installed')}
      </IntegrationStatusPill>
    ) : (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.settings.AgentSkillSetupPanel.5289300939', 'Not installed')}
      </IntegrationStatusPill>
    )

  const liveStatus = (
    <span className="inline-flex" role="status" aria-live="polite">
      {statusPill}
    </span>
  )
  const showInstall =
    (!installed || showInstallWhenInstalled) &&
    wslCliStatus !== 'up-to-date' &&
    wslCliStatus !== 'checking'
  const SetupIcon = terminalOpening ? Loader2 : Terminal
  const actionRow = (
    <div
      className={cn('flex flex-wrap items-center gap-2', variant === 'row' ? 'shrink-0' : 'mt-3')}
    >
      {showInstall && setupCommandFailedCode === null ? (
        <Button
          type="button"
          variant={installVariant}
          size="sm"
          onClick={openSetupTerminal}
          disabled={terminalOpen || installDisabled || terminalOpening}
        >
          <SetupIcon className={cn('size-3.5', terminalOpening && 'animate-spin')} />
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
          variant="ghost"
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
              ? installDisabled || terminalOpening || setupAttemptRunning
              : loading
          }
        >
          <RefreshCw className={cn('size-3.5', (loading || terminalOpening) && 'animate-spin')} />
          {setupCommandFailedCode !== null
            ? t('auto.components.settings.AgentSkillSetupPanel.retrySetup', 'Retry')
            : t('auto.components.settings.AgentSkillSetupPanel.c689392435', 'Re-check')}
        </Button>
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

  return (
    <div
      className={cn(
        'min-w-0',
        variant === 'card' ? 'rounded-xl border border-border bg-muted/20' : null,
        className
      )}
    >
      <div
        className={variant === 'card' ? cn('px-5 pt-5', terminalOpen ? 'pb-2' : 'pb-5') : 'pt-1.5'}
      >
        {variant === 'row' ? (
          <SkillSetupRow
            title={
              <span className="flex flex-wrap items-center gap-2">
                <span>{title}</span>
                {liveStatus}
              </span>
            }
            description={description}
            actions={actionRow}
            error={error}
          >
            <AgentSkillSetupFailureNotice exitCode={setupCommandFailedCode} />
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
                    {liveStatus}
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
        <div
          className={cn(
            'min-w-0 max-w-full overflow-hidden',
            variant === 'card' ? 'px-5 pb-5' : 'mt-2'
          )}
        >
          <SkillSetupCommand command={openTerminalCommand} onCopy={copyActiveCommand} />
          <OnboardingInlineCommandTerminal
            key={terminalAttempt}
            worktreeId={terminalWorktreeId}
            command={openTerminalCommand}
            prepareCommandForShell={terminalSnapshot.prepareCommandForShell}
            title={terminalTitle}
            description={t(
              'auto.components.settings.AgentSkillSetupPanel.runCommandDescription',
              'Press Enter to run the command.'
            )}
            ariaLabel={terminalAriaLabel}
            terminalHeightPx={terminalHeightPx}
            shellOverride={terminalSnapshot.shellOverride}
            terminalTopMarginPx={8}
            descriptionPaddingClassName="px-4 py-2"
            autoScrollIntoView={false}
            onTerminalExit={handleTerminalExit}
            onCommandFinished={handleSetupCommandFinished}
          />
        </div>
      ) : null}
    </div>
  )
}
