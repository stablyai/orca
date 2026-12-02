import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentStartupShell } from './tui-agent-startup-shell'

export const CURSOR_GIT_BASH_ENVIRONMENT = ['MSYSTEM', 'EXEPATH', 'SHELL'] as const

export function scopeCursorWindowsHookEnvironment(
  command: string,
  agent: TuiAgent,
  platform: NodeJS.Platform | null,
  shell: AgentStartupShell
): string {
  if (agent !== 'cursor' || platform !== 'win32' || shell !== 'posix') {
    return command
  }
  // Git Bash restores an unset MSYSTEM when it starts a native Windows executable.
  const emptyMarkers = CURSOR_GIT_BASH_ENVIRONMENT.map((name) => `${name}=`).join(' ')
  return `(export ${emptyMarkers}; ${command})`
}
