import { SkillSetupCommand } from './SkillSetupCommand'
import { SkillSetupRow } from './SkillSetupRow'
import { SkillSetupCardHeader } from './SkillSetupCardHeader'
import { useSkillSetupTerminal } from './use-skill-setup-terminal'
// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { SkillFreshnessStatusPill } from '../freshness/SkillFreshnessStatusPill'
import { OnboardingInlineCommandTerminal } from '../../onboarding/OnboardingInlineCommandTerminal'
import { AgentSkillSetupFailureNotice } from './AgentSkillSetupFailureNotice'
import type { WslAgentSkillSetupPanelProps } from './wsl-agent-skill-setup-panel-props'
import { WslSkillSetupActions } from './WslSkillSetupActions'
import { WslSkillSetupStatusPill } from './WslSkillSetupStatusPill'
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
  terminalShellOverride: shellOverride,
  terminalRuntime: runtime,
  leading,
  icon,
  variant = 'card',
  className,
  hideHeader = false,
  onBeforeOpenTerminal,
  showInstallWhenInstalled = true,
  showRecheckWhenInstalled = true,
  installLabel,
  installVariant = 'outline',
  actionHint,
  footer,
  onRecheck,
  freshnessSkillName
}: WslAgentSkillSetupPanelProps): React.JSX.Element {
  const checklist = variant === 'checklist'
  const isRow = variant === 'row' || checklist
  const t = useTranslate()
  const resolvedInstallLabel =
    installLabel ?? t('auto.components.settings.AgentSkillSetupPanel.installLabel', 'Install')
  const activeCommand = installed ? (installedCommand ?? command) : command
  const setup = useSkillSetupTerminal({
    command: activeCommand,
    shellOverride,
    runtime,
    onBeforeOpen: onBeforeOpenTerminal,
    onRecheck,
    freshnessSkillName
  })
  const { terminalOpen, terminalSnapshot, failedExitCode } = setup
  // Pin open terminals to click-time command/runtime because command changes trigger auto-insertion.
  const openTerminalCommand = terminalSnapshot?.copiedCommand ?? activeCommand

  const statusPill = (
    <WslSkillSetupStatusPill
      setupFailed={failedExitCode !== null}
      installed={installed}
      loading={loading}
      freshnessSkillName={freshnessSkillName}
      hideCurrent={isRow}
    />
  )
  const actionRow = (
    <WslSkillSetupActions
      setup={setup}
      isRow={isRow}
      checklist={checklist}
      installed={installed}
      loading={loading}
      installDisabled={installDisabled}
      installLabel={resolvedInstallLabel}
      installVariant={installVariant}
      showInstall={!installed || showInstallWhenInstalled}
      showRecheck={!installed || showRecheckWhenInstalled}
      onRecheck={onRecheck}
      freshnessSkillName={freshnessSkillName}
    />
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
            <AgentSkillSetupFailureNotice exitCode={failedExitCode} />
            {actionHint}
          </SkillSetupRow>
        ) : (
          <>
            {hideHeader ? (
              <>
                {error ? (
                  <p className="text-[12px] text-destructive wrap-anywhere">{error}</p>
                ) : null}
                {/* hideHeader drops the title row; keep freshness so guided hubs still surface updates. */}
                {installed && freshnessSkillName && failedExitCode === null ? (
                  <div className="mb-2">
                    <SkillFreshnessStatusPill skillName={freshnessSkillName} />
                  </div>
                ) : null}
              </>
            ) : (
              <SkillSetupCardHeader
                leading={leading}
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
              <AgentSkillSetupFailureNotice exitCode={failedExitCode} />
              {actionHint ? <div className="mt-2">{actionHint}</div> : null}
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
          <SkillSetupCommand command={openTerminalCommand} />
          <OnboardingInlineCommandTerminal
            key={setup.terminalAttempt}
            worktreeId={terminalWorktreeId}
            command={openTerminalCommand}
            prepareCommandForShell={terminalSnapshot.prepareCommandForShell}
            title={terminalTitle}
            description={t(
              'auto.components.settings.AgentSkillSetupPanel.runCommandDescription',
              'Press Enter to run the command.'
            )}
            ariaLabel={terminalAriaLabel}
            shellOverride={terminalSnapshot.shellOverride}
            terminalTopMarginPx={8}
            descriptionPaddingClassName="px-4 py-2"
            autoScrollIntoView={false}
            onTerminalExit={setup.handleTerminalExit}
            onCommandFinished={setup.handleCommandFinished}
          />
        </div>
      ) : null}
    </div>
  )
}
