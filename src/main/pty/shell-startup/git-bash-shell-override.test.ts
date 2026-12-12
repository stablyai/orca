import { describe, expect, it } from 'vitest'
import type { AsyncGitBashPathOptions } from './git-bash'
import { resolveWindowsGitBashShellOverrideAsync } from './git-bash-shell-override'

const env = { ProgramFiles: 'C:\\Program Files', Path: 'C:\\Windows\\System32' }
const gitBashPath = 'C:\\Program Files\\Git\\bin\\bash.exe'

describe('resolveWindowsGitBashShellOverrideAsync', () => {
  it('sends Git Bash by path, since the Rust host spawns names literally and PATH bash.exe is WSL', async () => {
    const options: AsyncGitBashPathOptions = {
      platform: 'win32',
      env,
      pathExists: async (path: string) => path === gitBashPath
    }
    await expect(resolveWindowsGitBashShellOverrideAsync('git-bash', options)).resolves.toBe(
      gitBashPath
    )
    await expect(resolveWindowsGitBashShellOverrideAsync('Git-Bash', options)).resolves.toBe(
      gitBashPath
    )
    await expect(resolveWindowsGitBashShellOverrideAsync('bash.exe', options)).resolves.toBe(
      gitBashPath
    )
  })

  it('falls back to PowerShell for git-bash when Git Bash is missing, as the Node daemon does', async () => {
    const options: AsyncGitBashPathOptions = {
      platform: 'win32',
      env,
      pathExists: async () => false
    }
    await expect(resolveWindowsGitBashShellOverrideAsync('git-bash', options)).resolves.toBe(
      'powershell.exe'
    )
    await expect(resolveWindowsGitBashShellOverrideAsync('Git-Bash', options)).resolves.toBe(
      'powershell.exe'
    )
    await expect(resolveWindowsGitBashShellOverrideAsync('bash.exe', options)).resolves.toBe(
      'bash.exe'
    )
  })
})
