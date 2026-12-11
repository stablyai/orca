import { describe, expect, it } from 'vitest'
import { resolveWindowsHostShellRequestAsync } from '../../../pty/shell-startup/windows-host-shell-request'
import {
  resolveWindowsPowerShellLaunch,
  type WindowsPowerShellResolveOptions
} from './powershell-executable'
import { resolveWindowsPowerShellLaunchAsync } from './powershell-launch-async'

const LOCAL = 'C:\\Users\\u\\AppData\\Local'
const INBOX = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const STORE_ALIAS = `${LOCAL}\\Microsoft\\WindowsApps\\Microsoft.PowerShell_8wekyb3d8bbwe\\pwsh.exe`
const STORE_TARGET =
  'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.7.0.0_x64__8wekyb3d8bbwe\\pwsh.exe'

/** A Windows machine as directory listings, real files and Store alias links. */
function machine(layout: {
  dirs?: Record<string, string[]>
  files?: string[]
  aliases?: Record<string, string>
  path?: string
}): WindowsPowerShellResolveOptions {
  const files = new Set([INBOX, ...(layout.files ?? [])])
  return {
    platform: 'win32',
    env: {
      ProgramW6432: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: LOCAL,
      USERPROFILE: 'C:\\Users\\u',
      SystemRoot: 'C:\\Windows',
      Path: layout.path ?? 'C:\\Windows\\System32'
    },
    listDirectory: (dir) => layout.dirs?.[dir] ?? [],
    isRealExecutable: (path) => files.has(path),
    resolveAppExecutionAlias: (path) => layout.aliases?.[path] ?? null,
    readAppPaths: () => []
  }
}

describe('resolveWindowsPowerShellLaunch', () => {
  it('searches install dirs before PATH, highest Program Files major first, preview last', () => {
    const options = machine({
      dirs: {
        'C:\\Program Files\\PowerShell': ['7', '8-preview'],
        'C:\\Program Files (x86)\\PowerShell': ['8']
      },
      files: [
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        'C:\\Program Files\\PowerShell\\8-preview\\pwsh.exe',
        'C:\\Program Files (x86)\\PowerShell\\8\\pwsh.exe',
        'C:\\tools\\pwsh.exe'
      ],
      path: 'C:\\tools'
    })
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'auto', options)).toBe(
      'C:\\Program Files (x86)\\PowerShell\\8\\pwsh.exe'
    )
  })

  it('finds a Store install off PATH through its package alias, never the alias itself', async () => {
    const options = machine({
      dirs: {
        [`${LOCAL}\\Microsoft\\WindowsApps`]: ['Microsoft.PowerShell_8wekyb3d8bbwe']
      },
      files: [STORE_TARGET],
      aliases: { [STORE_ALIAS]: STORE_TARGET }
    })
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'auto', options)).toBe(STORE_TARGET)
    await expect(resolveWindowsPowerShellLaunchAsync('pwsh.exe', 'auto', options)).resolves.toBe(
      STORE_TARGET
    )
  })

  it('uses a preview build only when no stable one exists', () => {
    const preview = 'C:\\Program Files\\PowerShell\\8-preview\\pwsh.exe'
    const options = machine({
      dirs: { 'C:\\Program Files\\PowerShell': ['8-preview'] },
      files: [preview, 'C:\\Users\\u\\.dotnet\\tools\\pwsh.exe']
    })
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'auto', options)).toBe(
      'C:\\Users\\u\\.dotnet\\tools\\pwsh.exe'
    )
    expect(
      resolveWindowsPowerShellLaunch(
        'powershell.exe',
        'auto',
        machine({ dirs: { 'C:\\Program Files\\PowerShell': ['8-preview'] }, files: [preview] })
      )
    ).toBe(preview)
  })

  it('classifies a Store alias by its target, so a preview package waits for stable installs', () => {
    const previewTarget =
      'C:\\Program Files\\WindowsApps\\Microsoft.PowerShellPreview_7.8.0.0_x64__8wekyb3d8bbwe\\pwsh.exe'
    const dotnet = 'C:\\Users\\u\\.dotnet\\tools\\pwsh.exe'
    const options = machine({
      files: [previewTarget, dotnet],
      aliases: { [`${LOCAL}\\Microsoft\\WindowsApps\\pwsh.exe`]: previewTarget }
    })
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'auto', options)).toBe(dotnet)
  })

  it('opens inbox 5.1 for Auto or explicit 7+ when no pwsh exists, and when 5.1 is chosen', () => {
    const options = machine({ files: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'] })
    const none = machine({})
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'auto', none)).toBe(INBOX)
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'pwsh.exe', none)).toBe(INBOX)
    expect(resolveWindowsPowerShellLaunch('pwsh.exe', undefined, none)).toBe(INBOX)
    expect(resolveWindowsPowerShellLaunch('powershell.exe', 'powershell.exe', options)).toBe(INBOX)
    expect(resolveWindowsPowerShellLaunch('cmd.exe', 'auto', options)).toBeNull()
  })
})

describe('resolveWindowsHostShellRequestAsync', () => {
  it('sends an absolute PowerShell path with no implementation, so no host rewrites it', async () => {
    const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    const withPwsh = machine({ dirs: { 'C:\\Program Files\\PowerShell': ['7'] }, files: [pwsh] })
    const send = (
      shellOverride: string,
      implementation: 'auto' | 'pwsh.exe' | 'powershell.exe',
      powerShell: WindowsPowerShellResolveOptions
    ) =>
      resolveWindowsHostShellRequestAsync(
        {
          shellOverride,
          terminalWindowsPowerShellImplementation: implementation,
          env: powerShell.env
        },
        { gitBash: { platform: 'win32', pathExists: async () => false }, powerShell }
      )

    await expect(send('powershell.exe', 'auto', withPwsh)).resolves.toEqual({
      shellOverride: pwsh,
      terminalWindowsPowerShellImplementation: undefined
    })
    await expect(send('powershell.exe', 'auto', machine({}))).resolves.toEqual({
      shellOverride: INBOX,
      terminalWindowsPowerShellImplementation: undefined
    })
    // Hosts that rewrite a path to a bare pwsh.exe when given an implementation would fail here.
    const storeOffPath = machine({
      dirs: { [`${LOCAL}\\Microsoft\\WindowsApps`]: ['Microsoft.PowerShell_8wekyb3d8bbwe'] },
      files: [STORE_TARGET],
      aliases: { [STORE_ALIAS]: STORE_TARGET }
    })
    await expect(send('powershell.exe', 'pwsh.exe', storeOffPath)).resolves.toEqual({
      shellOverride: STORE_TARGET,
      terminalWindowsPowerShellImplementation: undefined
    })
    // Missing Git Bash falls back to PowerShell, which is then resolved like any other request.
    await expect(send('git-bash', 'auto', withPwsh)).resolves.toEqual({
      shellOverride: pwsh,
      terminalWindowsPowerShellImplementation: undefined
    })
  })
})
