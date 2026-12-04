import { AiVaultSessionSurfaceSwitchMenuItems } from '../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import type { AiVaultTerminalForkPlacement } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'

/** Forks the pane's own CLI conversation into a copy, so the running conversation is left alone. */
export function PaneCliSessionForkMenuItems({
  onFork
}: {
  onFork: (placement: AiVaultTerminalForkPlacement) => void
}): React.JSX.Element {
  return (
    <AiVaultSessionSurfaceSwitchMenuItems
      action="resume"
      menuKind="dropdown"
      tooltipSide="right"
      showCliTooltip={false}
      onResumeInNewCli={(_event, placement) => onFork(placement)}
    />
  )
}
