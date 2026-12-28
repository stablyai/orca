import { expect, it } from 'vitest'
import { createPtyShellLaunchPlan } from '../../../daemon/pty-subprocess/shell-launch-plan'
import { resolveWindowsHostShellRequestAsync } from '../../../pty/shell-startup/windows-host-shell-request'
import { createLocalPtyLaunchPlan } from '../../local-pty/local-pty-launch-plan'

it('keeps an exact powershell.exe path for the daemon even when auto finds PowerShell 7', async () => {
  const request = {
    shellOverride: 'C:\\Portable Tools\\powershell.exe',
    terminalWindowsPowerShellImplementation: 'auto' as const,
    env: { PATH: 'C:\\PowerShell\\7' }
  }
  const options = {
    powerShell: {
      platform: 'win32' as const,
      isRealExecutable: (path: string) =>
        path === request.shellOverride || path === 'C:\\PowerShell\\7\\pwsh.exe',
      listDirectory: () => [],
      readAppPaths: () => []
    }
  }
  expect((await resolveWindowsHostShellRequestAsync(request, options)).shellOverride).toBe(
    'C:\\PowerShell\\7\\pwsh.exe'
  )
  for (const terminalShellArgs of [[], ['-NoLogo', '-File', 'C:\\My Profile\\start.ps1']]) {
    const custom = { ...request, terminalShellArgs }
    expect(await resolveWindowsHostShellRequestAsync(custom, options)).toEqual({
      shellOverride: 'C:\\Portable Tools\\powershell.exe',
      terminalWindowsPowerShellImplementation: undefined
    })
  }
})

it.runIf(process.platform === 'win32')(
  'keeps the configured PowerShell executable and its argv in both Windows PTY owners',
  () => {
    const options = {
      sessionId: 'windows-custom-shell-test',
      cols: 80,
      rows: 24,
      cwd: 'D:\\workspace',
      shellOverride: 'C:\\Portable Tools\\pwsh.exe',
      terminalShellArgs: ['-NoLogo', '-File', 'C:\\My Profile\\start.ps1'],
      terminalWindowsPowerShellImplementation: 'powershell.exe'
    } as const
    const spawn = {
      ...options,
      terminalShellArgs: [...options.terminalShellArgs]
    }

    expect(createPtyShellLaunchPlan(spawn, {})).toMatchObject({
      shellPath: options.shellOverride,
      shellArgs: options.terminalShellArgs,
      windowsFallbackAttempts: []
    })
    expect(
      createLocalPtyLaunchPlan(spawn, () => ({
        getWindowsPowerShellImplementation: () => 'powershell.exe'
      }))
    ).toMatchObject({
      shellPath: options.shellOverride,
      shellArgs: options.terminalShellArgs,
      windowsFallbackAttempts: []
    })
  }
)
