import { writeTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { STARTUP_CWD_FALLBACK_NOTICE } from '../../../../../../shared/shell/launch/startup-cwd-fallback'
import { brandDisplayText } from '../../../../../../shared/quibo/display-text'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** Tells the pane its saved folder was gone, so its terminal started at the workspace root. */
export function writeStartupCwdFallbackNotice(
  session: ConnectPanePtySession,
  result: unknown
): void {
  if (!result || typeof result !== 'object' || !('startupCwdFallback' in result)) {
    return
  }
  if (!result.startupCwdFallback) {
    return
  }
  writeTerminalOutput(session.pane.terminal, brandDisplayText(STARTUP_CWD_FALLBACK_NOTICE), {
    foreground: shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
  })
}
