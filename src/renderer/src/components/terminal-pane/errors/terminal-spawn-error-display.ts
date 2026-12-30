import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { resolveClientEnvironmentFooter } from '@/app-shell/platform/client-environment-info'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  LEGACY_PTY_ALLOCATION_HINT,
  LEGACY_TERMINAL_PROCESS_LIMIT_HINT,
  PTY_ALLOCATION_HINT,
  TERMINAL_HOST_CAP_HINT,
  TERMINAL_PROCESS_LIMIT_HINT,
  TERMINAL_SPAWN_ISSUE_REQUEST,
  WORKSPACE_GIT_MISSING_HINT
} from '../../../../../shared/terminal/pty/lifecycle/terminal-spawn-error-copy'
import { withoutTerminalHostCapCounts } from '../../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'

/** Localizes recognized host spawn errors for the viewer. */
export function localizeTerminalSpawnHints(error: string, t: Translate = translate): string {
  if (error === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED) {
    return t(
      'components.native-chat.notices.antigravityNativeAccountChanged',
      ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
    )
  }
  const ptyAllocation = t(
    'auto.components.terminal.pane.TerminalErrorToast.ptyAllocationLimit',
    PTY_ALLOCATION_HINT
  )
  const processLimit = t(
    'auto.components.terminal.pane.TerminalErrorToast.terminalProcessLimit',
    TERMINAL_PROCESS_LIMIT_HINT
  )
  const hostCap = t(
    'auto.components.terminal.pane.TerminalErrorToast.hostTerminalCap',
    TERMINAL_HOST_CAP_HINT
  )
  // Why a replacer: a translation containing `$&` would otherwise be read as a substitution.
  // The cap's counts are for agents; the toast keeps its translated hint.
  return withoutTerminalHostCapCounts(error)
    .replaceAll(WORKSPACE_GIT_MISSING_HINT, () =>
      t(
        'auto.components.terminal.pane.TerminalErrorToast.workspaceGitMissing',
        WORKSPACE_GIT_MISSING_HINT
      )
    )
    .replaceAll(LEGACY_PTY_ALLOCATION_HINT, () => ptyAllocation)
    .replaceAll(PTY_ALLOCATION_HINT, () => ptyAllocation)
    .replaceAll(LEGACY_TERMINAL_PROCESS_LIMIT_HINT, () => processLimit)
    .replaceAll(TERMINAL_PROCESS_LIMIT_HINT, () => processLimit)
    .replaceAll(TERMINAL_HOST_CAP_HINT, () => hostCap)
}

/** Drops the host's plain-text issue request where the toast renders its own linked one. */
export function withoutTerminalSpawnIssueRequest(error: string): string {
  const suffix = ` ${TERMINAL_SPAWN_ISSUE_REQUEST}`
  return error
    .split('\n')
    .map((line) =>
      line.includes('Failed to spawn shell "') && line.endsWith(suffix)
        ? line.slice(0, -suffix.length)
        : line
    )
    .join('\n')
}

const FAILED_SPAWN_SHELL = /failed to spawn shell "([^"\r\n]+)"/i

/** The shell a failed spawn names, which the footer reports instead of the client's default shell. */
export function failedSpawnShell(error: string): string | null {
  return FAILED_SPAWN_SHELL.exec(error)?.[1] ?? null
}

/** The client environment footer, naming the failed spawn's own shell (wsl.exe, say) over the default one. */
export function failedSpawnEnvironmentFooter(error: string): Promise<string> {
  const shell = failedSpawnShell(error)
  return resolveClientEnvironmentFooter(shell ? { shell } : {})
}
