import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveWindowsShellLaunchArgs } from './shell-args'

export function runPowerShellAgentCommands(...commands: string[]): string {
  const cwd = mkdtempSync(join(tmpdir(), 'orca-agent-exit-'))
  try {
    for (const agent of ['claude', 'codex', 'omp']) {
      writeFileSync(join(cwd, `${agent}.cmd`), '@exit /b %1\r\n')
    }
    const command = [
      'Set-StrictMode -Version Latest',
      ...commands.flatMap((line) => [line, 'prompt'])
    ].join('\n')
    const { shellArgs } = resolveWindowsShellLaunchArgs(
      'powershell.exe',
      cwd,
      cwd,
      undefined,
      command
    )
    return execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', ...shellArgs.filter((arg) => arg !== '-NoExit')],
      {
        cwd,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !/^(ORCA_|PATH$)/i.test(key))
          ),
          PATH: `${cwd};${process.env.SystemRoot}\\System32`,
          USERPROFILE: cwd,
          HOME: cwd,
          ORCA_IMAGE_PROTOCOL: 'kitty',
          ORCA_CODEX_ISOLATE: '0'
        },
        encoding: 'utf8',
        windowsHide: true
      }
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
