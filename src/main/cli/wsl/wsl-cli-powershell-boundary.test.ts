import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { CliInstallStatus } from '#shared/cli/cli-install-types'
import { buildWslBridgeScript, buildWslLauncher } from './wsl-cli-scripts'
import { resolveReadyWslCliState } from './wsl-cli-status'

const HOST_CLI_STATUS: CliInstallStatus = {
  platform: 'win32',
  commandName: 'orca-ide',
  commandPath: 'C:\\Program Files\\Orca\\orca-ide.cmd',
  pathDirectory: 'C:\\Program Files\\Orca',
  pathConfigured: true,
  launcherPath: 'C:\\Program Files\\Orca\\orca-ide.cmd',
  installMethod: 'wrapper',
  supported: true,
  state: 'installed',
  currentTarget: 'C:\\Program Files\\Orca\\orca-ide.cmd',
  unsupportedReason: null,
  detail: 'Installed'
}

const FORWARDED_ARGS = [
  'terminal',
  'wait',
  '--terminal',
  'term_example',
  '--for',
  'tui-idle',
  '--wsl',
  'forwarded-wsl-value',
  '--orca',
  'forwarded-orca-value',
  '--debug',
  'forwarded-debug-value',
  '--deps',
  '["task_907c556bfed6"]',
  '--quoted-text',
  'tell me "what is next"',
  '--empty',
  '',
  '--trailing-backslash',
  'C:\\path with spaces\\',
  '--',
  'tail'
]

describe('WSL CLI PowerShell boundary', () => {
  it.skipIf(process.platform !== 'win32')(
    'preserves native argv and exit status through Windows PowerShell 5.1',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-wsl-powershell-boundary-'))
      const fixtureDir = join(root, 'fixture with spaces')
      const bridgePath = join(fixtureDir, 'orca-wsl-bridge.ps1')
      const targetPath = join(fixtureDir, 'argv-target.cjs')
      const wslCwd = join(root, 'WSL cwd with spaces')

      try {
        await mkdir(fixtureDir)
        await writeFile(bridgePath, buildWslBridgeScript(), 'utf8')
        await writeFile(
          targetPath,
          'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), cwd: process.env.ORCA_CLI_CWD ?? null, distro: process.env.ORCA_CLI_WSL_DISTRO ?? null }))\n',
          'utf8'
        )
        const invocations = [
          {
            bridgeArgs: [
              process.execPath,
              '-WslCwd',
              wslCwd,
              '-WslDistro',
              'Ubuntu Work',
              targetPath,
              ...FORWARDED_ARGS
            ],
            expected: { argv: FORWARDED_ARGS, cwd: wslCwd, distro: 'Ubuntu Work' }
          },
          {
            bridgeArgs: [process.execPath, '-WslCwd', wslCwd, targetPath, ...FORWARDED_ARGS],
            expected: { argv: FORWARDED_ARGS, cwd: wslCwd, distro: null }
          },
          {
            bridgeArgs: [process.execPath, '-WslCwd', wslCwd, targetPath],
            expected: { argv: [], cwd: wslCwd, distro: null }
          },
          {
            bridgeArgs: [process.execPath, targetPath, ...FORWARDED_ARGS],
            expected: { argv: FORWARDED_ARGS, cwd: null, distro: null }
          }
        ]
        for (const { bridgeArgs, expected } of invocations) {
          const result = spawnSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              bridgePath,
              ...bridgeArgs
            ],
            {
              encoding: 'utf8',
              windowsHide: true,
              env: {
                ...process.env,
                ORCA_CLI_CWD: 'stale',
                ORCA_CLI_WSL_DISTRO: 'stale-distro',
                WSL_DISTRO_NAME: 'wrong-distro'
              }
            }
          )

          expect(result.error).toBeUndefined()
          expect(result.stderr).toBe('')
          expect(result.status).toBe(0)
          expect(JSON.parse(result.stdout.trim())).toEqual(expected)
        }

        const exitResult = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            bridgePath,
            process.execPath,
            '-e',
            'process.exit(23)'
          ],
          { encoding: 'utf8', windowsHide: true }
        )
        expect(exitResult.error).toBeUndefined()
        expect(exitResult.status).toBe(23)
      } finally {
        await removeTree(root)
      }
    }
  )

  it('resolves PowerShell via wslpath instead of hardcoding /mnt/c for custom automount roots and SystemRoot', async () => {
    const customPowerShell = 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    const commands: string[] = []
    const ready = await resolveReadyWslCliState({
      platform: 'win32',
      distro: 'Ubuntu',
      powerShellPath: customPowerShell,
      getHostStatus: async () => HOST_CLI_STATUS,
      run: async (_distro, command) => {
        commands.push(command)
        if (command === 'printf %s "$HOME"') {
          return '/home/user'
        }
        return 'yes'
      }
    })

    expect('status' in ready).toBe(false)
    const interopCheck = commands[1] ?? ''
    expect(interopCheck).toContain(`wslpath -u '${customPowerShell}'`)
    expect(interopCheck).not.toContain(
      '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
    )

    const launcher = buildWslLauncher(
      'C:\\Program Files\\Orca\\orca-ide.cmd',
      '/home/user/.local/share/orca/orca-wsl-bridge.ps1',
      customPowerShell
    )
    expect(launcher).toContain(`wslpath -u '${customPowerShell}'`)
    expect(launcher).not.toContain('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe')
  })

  it.skipIf(process.platform === 'win32')(
    'runs the interop probe and generated WSL launcher under a custom automount root without powershell.exe on PATH',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-wsl-custom-automount-'))
      const fakeBin = join(root, 'bin')
      const fakeHome = join(root, 'home')
      const mountedPowerShell = join(
        root,
        'mnt',
        'host',
        'd',
        'Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      )
      const customPowerShell = 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
      const env = {
        PATH: `${fakeBin}:/usr/bin:/bin`,
        HOME: fakeHome,
        WSL_INTEROP: '/run/WSL/test_interop',
        WSL_DISTRO_NAME: 'CustomRootDistro'
      }

      try {
        await mkdir(fakeBin, { recursive: true })
        await mkdir(join(fakeHome, '.local', 'share', 'orca'), { recursive: true })
        await mkdir(
          join(root, 'mnt', 'host', 'd', 'Windows', 'System32', 'WindowsPowerShell', 'v1.0'),
          {
            recursive: true
          }
        )

        // Fake wslpath maps the configured SystemRoot under /mnt/host/d (never /mnt/c).
        await writeFile(
          join(fakeBin, 'wslpath'),
          [
            '#!/bin/sh',
            'if [ "$1" = "-u" ]; then',
            `  if [ "$2" = '${customPowerShell}' ]; then`,
            `    printf '%s\\n' '${mountedPowerShell}'`,
            '    exit 0',
            '  fi',
            '  exit 1',
            'fi',
            'if [ "$1" = "-w" ]; then',
            '  printf "C:\\\\converted\\\\%s\\n" "$2"',
            '  exit 0',
            'fi',
            'exit 1'
          ].join('\n'),
          'utf8'
        )
        await chmod(join(fakeBin, 'wslpath'), 0o755)

        await writeFile(mountedPowerShell, '#!/bin/sh\nprintf "PS_OK:%s\\n" "$*"\n', 'utf8')
        await chmod(mountedPowerShell, 0o755)

        const runInPosixSh = async (_distro: string, command: string): Promise<string> =>
          execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8', env })

        const ready = await resolveReadyWslCliState({
          platform: 'win32',
          distro: 'CustomRootDistro',
          powerShellPath: customPowerShell,
          getHostStatus: async () => HOST_CLI_STATUS,
          run: runInPosixSh
        })
        expect('status' in ready).toBe(false)

        const launcherPath = join(root, 'orca-ide')
        await writeFile(
          launcherPath,
          buildWslLauncher(
            'C:\\Program Files\\Orca\\orca-ide.cmd',
            join(fakeHome, '.local', 'share', 'orca', 'orca-wsl-bridge.ps1'),
            customPowerShell
          ),
          'utf8'
        )
        await chmod(launcherPath, 0o755)

        const launchResult = spawnSync(launcherPath, ['status', '--json'], {
          encoding: 'utf8',
          env,
          cwd: fakeHome
        })
        expect(launchResult.status).toBe(0)
        expect(launchResult.stdout).toContain('PS_OK:-NoProfile -ExecutionPolicy Bypass -File')
        expect(launchResult.stdout).toContain('status --json')

        // When wslpath fails to resolve powershell.exe, both probe and launcher fail cleanly.
        const missingReady = await resolveReadyWslCliState({
          platform: 'win32',
          distro: 'CustomRootDistro',
          powerShellPath: 'Z:\\Missing\\powershell.exe',
          getHostStatus: async () => HOST_CLI_STATUS,
          run: runInPosixSh
        })
        expect('status' in missingReady && missingReady.status.state).toBe('unsupported')

        const missingLauncherPath = join(root, 'orca-ide-missing')
        await writeFile(
          missingLauncherPath,
          buildWslLauncher(
            'C:\\Program Files\\Orca\\orca-ide.cmd',
            join(fakeHome, '.local', 'share', 'orca', 'orca-wsl-bridge.ps1'),
            'Z:\\Missing\\powershell.exe'
          ),
          'utf8'
        )
        await chmod(missingLauncherPath, 0o755)
        const missingLaunch = spawnSync(missingLauncherPath, ['status'], {
          encoding: 'utf8',
          env,
          cwd: fakeHome
        })
        expect(missingLaunch.status).toBe(1)
        expect(missingLaunch.stderr).toContain('could not find powershell.exe')
      } finally {
        await removeTree(root)
      }
    }
  )
})
