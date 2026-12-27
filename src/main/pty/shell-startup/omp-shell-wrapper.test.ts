import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import {
  getPowerShellEscapeNativeArgsFunction,
  quotePowerShellLiteral
} from '#shared/shell/launch/powershell-native-argument'
import { getPosixOmpShellWrapper, getPowerShellOmpShellWrapper } from './omp-shell-wrapper'
import { getPowerShellOsc133Bootstrap } from './powershell-osc133-bootstrap'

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

it.skipIf(process.platform !== 'win32')(
  'forwards piped stdin to omp in Windows PowerShell while preserving args, extension and exit code',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-ps-omp-stdin-'))
    try {
      const capturePath = join(root, 'records.jsonl')
      const scriptPath = join(root, 'capture.js')
      const extensionPath = join(root, 'status-extension.js')
      writeFileSync(extensionPath, '// status extension fixture\n')
      writeFileSync(
        scriptPath,
        [
          "const fs = require('node:fs')",
          "const stdin = fs.readFileSync(0, 'utf8')",
          'const argv = process.argv.slice(2)',
          `fs.appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv, stdin }) + '\\n')`,
          "const exitIdx = argv.indexOf('--exit')",
          'if (exitIdx !== -1) process.exitCode = Number(argv[exitIdx + 1])'
        ].join('\n')
      )
      writeFileSync(
        join(root, 'omp.cmd'),
        [
          '@IF EXIST "%~dp0\\node.exe" (',
          `  "${process.execPath}" "${scriptPath}" %*`,
          ') ELSE (',
          `  "${process.execPath}" "${scriptPath}" %*`,
          ')',
          ''
        ].join('\r\n')
      )

      const env = {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ORCA_'))),
        ORCA_OMP_STATUS_EXTENSION: extensionPath
      }

      const cmdResult = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          [
            `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
            getPowerShellEscapeNativeArgsFunction(),
            getPowerShellOmpShellWrapper(),
            `'review this diff' | omp -p 'say "hi"'`,
            'if ($LASTEXITCODE -ne 0) { exit 91 }',
            `@('line 1', 'line 2') | omp read --exit 17`,
            'if ($LASTEXITCODE -ne 17) { exit 92 }',
            `omp -p 'no pipe'`,
            'exit $LASTEXITCODE'
          ].join('\n')
        ],
        cwd: root,
        env
      })
      expect(cmdResult.code, JSON.stringify(cmdResult)).toBe(0)

      // Also verify an npm-style ExternalScript shim (`omp.ps1`) through the minified OSC 133 bootstrap payload.
      const ps1Bin = join(root, 'ps1-bin')
      mkdirSync(ps1Bin)
      writeFileSync(
        join(ps1Bin, 'omp.ps1'),
        [
          'if ($MyInvocation.ExpectingInput) {',
          `  $input | & ${quotePowerShellLiteral(process.execPath)} ${quotePowerShellLiteral(scriptPath)} @args`,
          '} else {',
          `  & ${quotePowerShellLiteral(process.execPath)} ${quotePowerShellLiteral(scriptPath)} @args`,
          '}',
          'exit $LASTEXITCODE'
        ].join('\r\n')
      )
      const ps1Result = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          [
            `$env:PATH = ${quotePowerShellLiteral(`${ps1Bin};`)} + $env:PATH`,
            getPowerShellOsc133Bootstrap(),
            `'from ps1 pipe' | omp -p 'check' --exit 23`,
            'exit $LASTEXITCODE'
          ].join('\n')
        ],
        cwd: root,
        env
      })
      expect(ps1Result.code, JSON.stringify(ps1Result)).toBe(23)

      const records: { argv: string[]; stdin: string }[] = readFileSync(capturePath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))

      expect(records).toEqual([
        { argv: ['--extension', extensionPath, '-p', 'say "hi"'], stdin: 'review this diff\r\n' },
        { argv: ['read', '--exit', '17'], stdin: 'line 1\r\nline 2\r\n' },
        { argv: ['--extension', extensionPath, '-p', 'no pipe'], stdin: '' },
        {
          argv: ['--extension', extensionPath, '-p', 'check', '--exit', '23'],
          stdin: 'from ps1 pipe\r\n'
        }
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
