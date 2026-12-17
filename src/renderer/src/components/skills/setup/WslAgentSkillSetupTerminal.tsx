// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { OnboardingInlineCommandTerminal } from '../../onboarding/OnboardingInlineCommandTerminal'
import { SkillSetupCommand } from './SkillSetupCommand'
import type { SkillTerminalSnapshot } from './skill-terminal-snapshot'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export function WslAgentSkillSetupTerminal({
  variant,
  command,
  snapshot,
  attempt,
  worktreeId,
  title,
  ariaLabel,
  heightPx,
  onCopy,
  onTerminalExit,
  onCommandFinished
}: {
  variant: 'card' | 'inline' | 'row'
  command: string
  snapshot: SkillTerminalSnapshot
  attempt: number
  worktreeId: string
  title: string
  ariaLabel: string
  heightPx?: number
  onCopy: () => Promise<void>
  onTerminalExit: () => void
  onCommandFinished: (exitCode: number | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={cn(
        'min-w-0 max-w-full overflow-hidden',
        variant === 'card' ? 'px-5 pb-5' : 'mt-2'
      )}
    >
      <SkillSetupCommand command={command} onCopy={onCopy} />
      <OnboardingInlineCommandTerminal
        key={attempt}
        worktreeId={worktreeId}
        command={command}
        prepareCommandForShell={snapshot.prepareCommandForShell}
        title={title}
        description={t(
          'auto.components.settings.AgentSkillSetupPanel.runCommandDescription',
          'Press Enter to run the command.'
        )}
        ariaLabel={ariaLabel}
        terminalHeightPx={heightPx}
        shellOverride={snapshot.shellOverride}
        terminalTopMarginPx={8}
        descriptionPaddingClassName="px-4 py-2"
        autoScrollIntoView={false}
        onTerminalExit={onTerminalExit}
        onCommandFinished={onCommandFinished}
      />
    </div>
  )
}
