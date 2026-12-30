// Schedules that name something only the old kind of computer has: a script, a shell, a path.
import type { Automation } from '#shared/automations/automation-definition'

const WINDOWS_ONLY =
  /\b(?:powershell|pwsh|cmd\.exe|wsl(?:\.exe)?)\b|\.(?:ps1|bat|cmd|exe)\b|(?:^|[\s"'`(=])[A-Za-z]:[\\/]|%[A-Z_]{3,}%|\$env:/im
const POSIX_ONLY = /(?:^|[\s"'`(=])(?:\/(?:Users|home|opt|usr|etc|Volumes)\/|~\/)|\.sh\b/m

export function isComputerBoundAutomation(
  automation: Pick<Automation, 'prompt' | 'precheck'>,
  from: string,
  to: string
): boolean {
  if (from === to) {
    return false
  }
  const text = `${automation.precheck?.command ?? ''}\n${automation.prompt}`
  if (from === 'win32') {
    return WINDOWS_ONLY.test(text)
  }
  return to === 'win32' && POSIX_ONLY.test(text)
}
