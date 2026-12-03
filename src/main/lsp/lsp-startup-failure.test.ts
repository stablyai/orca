import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { diagnoseJdtlsStartupFailure, extractJdtlsLogPath } from './lsp-jdtls-startup-diagnosis'
import { LspStderrTail } from './lsp-startup-failure'

describe('jdtls startup diagnosis', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-jdtls-diagnosis-'))
    mkdirSync(join(dir, 'configuration'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('extracts Windows log paths with and without spaces from jdtls.bat output', () => {
    // Extract Windows backslash paths (with and without spaces) from exact jdtls.bat output.
    expect(
      extractJdtlsLogPath(
        'An error has occurred. See the log file\r\nC:\\orca-test\\tools\\jdtls-1.63.0\\configuration\\1795971976595.log.\r\nPress any key to continue . . . '
      )
    ).toBe('C:\\orca-test\\tools\\jdtls-1.63.0\\configuration\\1795971976595.log')
    expect(
      extractJdtlsLogPath(
        'An error has occurred. See the log file\r\nC:\\Program Files\\jdtls 1.63.0\\configuration\\1795971976595.log.\r\nPress any key to continue . . . '
      )
    ).toBe('C:\\Program Files\\jdtls 1.63.0\\configuration\\1795971976595.log')
  })

  it('falls back to the stderr log when the stdout log no longer exists', async () => {
    const missingLog = join(dir, 'configuration', 'missing.log')
    const stderrLog = join(dir, 'configuration', 'present.log')
    writeFileSync(
      stderrLog,
      'java.version=21.0.12\n!MESSAGE Missing Constraint: (osgi.ee=JavaSE)(version=25)\n'
    )

    await expect(
      diagnoseJdtlsStartupFailure({
        command: '/usr/local/bin/jdtls',
        exitCode: 13,
        signal: null,
        stdoutOutput: `An error has occurred. See the log file\n${missingLog}.`,
        lastStderrLine: `An error has occurred. See the log file ${stderrLog}.`
      })
    ).resolves.toBe('jdtls requires Java 25+, but is running on Java 21.0.12 (set JAVA_HOME)')
  })
})

describe('LspStderrTail', () => {
  it('bounds stderr that arrives without newlines', () => {
    const tail = new LspStderrTail()
    for (let i = 0; i < 200; i++) {
      tail.push(Buffer.from('x'.repeat(10_000)))
    }
    tail.push(Buffer.from('\nfatal: done\n'))
    expect(tail.getLastLine()).toBe('fatal: done')

    tail.push(Buffer.from('y'.repeat(50_000)))
    expect(tail.getLastLine()?.length).toBeLessThanOrEqual(2_000)
  })
})
