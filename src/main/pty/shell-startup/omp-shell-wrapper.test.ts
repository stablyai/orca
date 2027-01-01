import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  getPowerShellEscapeNativeArgsFunction,
  quotePowerShellLiteral
} from '#shared/shell/launch/powershell-native-argument'
import { getPosixOmpShellWrapper, getPowerShellOmpShellWrapper } from './omp-shell-wrapper'

it.skipIf(process.platform === 'win32')(
  'hides the macOS app identity from omp but keeps it in the pane shell',
  () => {
    const binDir = mkdtempSync(join(tmpdir(), 'orca-omp-wrapper-'))
    const report = 'printf "%s|" "${__CFBundleIdentifier-UNSET}" "$@"'
    try {
      writeFileSync(join(binDir, 'omp'), `#!/bin/sh\n${report}\n`, { mode: 0o755 })
      const script = `OSTYPE=darwin\n${getPosixOmpShellWrapper()}\nomp 'two words'\n${report}`
      expect(
        execFileSync('/bin/bash', ['--noprofile', '--norc', '-c', script], {
          encoding: 'utf8',
          env: {
            PATH: `${binDir}:/usr/bin:/bin`,
            ORCA_OMP_STATUS_EXTENSION: '/bin/sh',
            __CFBundleIdentifier: 'com.stablyai.orca'
          }
        })
      ).toBe('UNSET|--extension|/bin/sh|two words|com.stablyai.orca|')
    } finally {
      rmSync(binDir, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform !== 'win32')('forwards piped input to omp in Windows PowerShell', () => {
  const binDir = mkdtempSync(join(tmpdir(), 'orca-omp-wrapper-'))
  try {
    writeFileSync(join(binDir, 'omp.cmd'), '@findstr "^"\r\n')
    const script = [
      `$env:PATH = ${quotePowerShellLiteral(`${binDir};`)} + $env:PATH`,
      getPowerShellEscapeNativeArgsFunction(),
      getPowerShellOmpShellWrapper(),
      `'review this diff' | omp -p`
    ].join('\n')
    expect(
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8'
      })
    ).toContain('review this diff')
  } finally {
    rmSync(binDir, { recursive: true, force: true })
  }
})
