import { afterEach, expect, it } from 'vitest'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { CURSOR_LAUNCH_SPEC } from './cursor-acp-launch-spec'

const originalPlatform = process.platform
const GIT_BASH_SHELL = 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
const MSYS_ZSH_SHELL = 'C:\\msys64\\usr\\bin\\zsh.exe'

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

afterEach(() => setPlatform(originalPlatform))

// Both the resolved shell environment and Orca's own process carry the markers.
async function cursorChildEnv(
  platform: NodeJS.Platform,
  shell: string,
  launchEnv: Record<string, string> = {},
  shellKey = 'SHELL'
): Promise<NodeJS.ProcessEnv> {
  setPlatform(platform)
  const shellEnv = {
    MSYSTEM: 'MINGW64',
    EXEPATH: 'C:\\Program Files\\Git\\bin',
    [shellKey]: shell
  }
  const invocation = await resolveAcpLaunchInvocation(
    CURSOR_LAUNCH_SPEC,
    { variable: 'CURSOR_CONFIG_DIR', path: '/home/me/.cursor' },
    {
      resolveEnvironment: async () => ({ PATH: 'bin', HOME: '/home/me', ...shellEnv }),
      resolveLaunchEnv: () => launchEnv,
      resolveCommand: () => '/opt/cursor/cursor-agent',
      homePath: '/home/me',
      inheritedEnv: { PATH: 'bin', ...shellEnv },
      dataDirectory: '/home/me/.orca-data'
    }
  )
  return resolveProviderChildEnv(invocation, { PATH: 'bin', ...shellEnv })
}

// Git Bash's markers make cursor-agent run its PowerShell hook prelude in bash (#50797).
it('starts a Windows Cursor child without the Git Bash markers', async () => {
  const env = await cursorChildEnv('win32', GIT_BASH_SHELL)
  expect(env).not.toHaveProperty('MSYSTEM')
  expect(env).not.toHaveProperty('EXEPATH')
  expect(env).not.toHaveProperty('SHELL')
})

it("keeps a Windows user's own non-Git SHELL for the Cursor child", async () => {
  const env = await cursorChildEnv('win32', MSYS_ZSH_SHELL)
  expect(env).not.toHaveProperty('MSYSTEM')
  expect(env).not.toHaveProperty('EXEPATH')
  expect(env.SHELL).toBe(MSYS_ZSH_SHELL)
})

it('keeps a Git Bash SHELL the user set for Cursor in settings', async () => {
  const env = await cursorChildEnv('win32', GIT_BASH_SHELL, { SHELL: GIT_BASH_SHELL })
  expect(env).not.toHaveProperty('MSYSTEM')
  expect(env).not.toHaveProperty('EXEPATH')
  expect(env.SHELL).toBe(GIT_BASH_SHELL)
})

it('drops an inherited Git Bash SHELL whatever its case on Windows', async () => {
  const env = await cursorChildEnv('win32', GIT_BASH_SHELL, {}, 'Shell')
  expect(Object.keys(env).map((key) => key.toUpperCase())).not.toContain('SHELL')
})

it('leaves the Cursor child environment untouched elsewhere', async () => {
  const env = await cursorChildEnv('linux', GIT_BASH_SHELL)
  expect(env).toMatchObject({
    MSYSTEM: 'MINGW64',
    EXEPATH: 'C:\\Program Files\\Git\\bin',
    SHELL: GIT_BASH_SHELL
  })
})
