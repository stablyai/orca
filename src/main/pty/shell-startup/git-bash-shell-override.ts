import { WINDOWS_GIT_BASH_SHELL } from '../../../shared/shell/launch/windows-terminal-shell'
import { resolveGitBashPathAsync, type AsyncGitBashPathOptions } from './git-bash'

/** Mirrors the Node daemon's launch plan; the Rust terminal host spawns names as given, and
 *  `bash.exe` on PATH is WSL's. */
export async function resolveWindowsGitBashShellOverrideAsync(
  shell: string | undefined,
  options: AsyncGitBashPathOptions = {}
): Promise<string | undefined> {
  const trimmed = shell?.trim()
  if ((options.platform ?? process.platform) !== 'win32' || !trimmed) {
    return shell
  }
  if (trimmed === WINDOWS_GIT_BASH_SHELL) {
    return (await resolveGitBashPathAsync(options)) ?? 'powershell.exe'
  }
  const lower = trimmed.toLowerCase()
  if (lower === 'bash' || lower === 'bash.exe') {
    return (await resolveGitBashPathAsync(options)) ?? shell
  }
  return shell
}
