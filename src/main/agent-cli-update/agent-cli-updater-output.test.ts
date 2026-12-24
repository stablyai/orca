import { describe, expect, it } from 'vitest'
import { manualUpdateResult, plainUpdaterOutput } from './agent-cli-updater-output'

describe('plainUpdaterOutput', () => {
  it('keeps the last frame of a redrawn spinner line and drops escape codes', () => {
    const raw =
      '● From 1.19.4 → 1.19.6\n\u001b[?25l│\n◒ Upgrading\u001b[999D\u001b[J◐ Upgrading.\u001b[999D\u001b[J■ Upgrade failed\n\u001b[?25h■ Upgrade failed for npm (exit code 243).\r\n'
    expect(plainUpdaterOutput(raw)).toBe(
      '● From 1.19.4 → 1.19.6\n│\n■ Upgrade failed\n■ Upgrade failed for npm (exit code 243).'
    )
  })

  it('keeps text a short cursor move only nudges, and progress overwritten by carriage return', () => {
    expect(plainUpdaterOutput('npm \u001b[31mERR!\u001b[39m code\u001b[2D EACCES')).toBe(
      'npm ERR! code EACCES'
    )
    expect(plainUpdaterOutput('10%\r50%\r100%\ndone')).toBe('100%\ndone')
  })
})

describe('manualUpdateResult', () => {
  const cli = {
    program: '/custom/bin/dsh',
    realPath: '/custom/lib/node_modules/@deepseek-ai/dsh/bin/dsh',
    env: {},
    command: 'dsh',
    version: { prefixArgs: [], env: {} }
  }
  const cleanExit = { code: 0, stdout: '', stderr: '', stoppedBecause: null }
  const command = 'npm install -g --prefix /custom @deepseek-ai/dsh@latest'

  it('fails when requireVerifiedVersion is true and after or latest is unreadable on exit 0', async () => {
    const unreadAfter = await manualUpdateResult(
      'dsh',
      cli,
      null,
      '2.0.0',
      cleanExit,
      command,
      {},
      { requireVerifiedVersion: true }
    )
    expect(unreadAfter).toMatchObject({ ok: false, command })
    expect(unreadAfter.ok ? '' : unreadAfter.output).toContain('/custom/bin/dsh')

    const unreadLatest = await manualUpdateResult(
      'dsh',
      cli,
      '0.2.2',
      null,
      cleanExit,
      command,
      {},
      { requireVerifiedVersion: true }
    )
    expect(unreadLatest).toMatchObject({ ok: false, command })
    expect(unreadLatest.ok ? '' : unreadLatest.output).toContain('0.2.2')

    const verified = await manualUpdateResult(
      'dsh',
      cli,
      '2.0.0',
      '2.0.0',
      cleanExit,
      command,
      {},
      { requireVerifiedVersion: true }
    )
    expect(verified).toEqual({ ok: true })
  })
})
