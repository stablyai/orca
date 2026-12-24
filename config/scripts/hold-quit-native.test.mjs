import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe.runIf(process.platform === 'darwin')('macOS hold-to-quit local event monitor', () => {
  it('tracks Command+Q hold, release, modifiers, focus loss, and cancellation without TCC', () => {
    const root = path.resolve(import.meta.dirname, '../..')
    const temp = mkdtempSync(path.join(tmpdir(), 'orca-hold-quit-probe-'))
    try {
      const binary = path.join(temp, 'probe-hold-quit-monitor')
      execFileSync('clang', [
        '-fobjc-arc',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-DORCA_HOLD_QUIT_STANDALONE_PROBE',
        '-framework',
        'AppKit',
        '-framework',
        'CoreGraphics',
        '-framework',
        'ApplicationServices',
        path.join(root, 'native/macos-hold-quit/hold-quit-monitor.m'),
        path.join(root, 'native/macos-hold-quit/probe-hold-quit-monitor.m'),
        '-o',
        binary
      ])
      const output = execFileSync(binary, {
        encoding: 'utf8',
        env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
      })
      expect(output).toMatch(/\d+ assertions passed/)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }, 60000)
})
