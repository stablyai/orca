import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveServiceCommand } from './serve-app-launcher'

describe('resolveServiceCommand', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-service-command-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('rejects a directory passed as an explicit service command', () => {
    const command = join(root, 'orca-ide')
    mkdirSync(command, { mode: 0o755 })
    const deps = { platform: 'linux' as const, env: { ORCA_USER_DATA_PATH: join(root, 'profile') } }

    expect(() => resolveServiceCommand(command, deps)).toThrow(
      expect.objectContaining({ code: 'invalid_argument' })
    )
  })

  it('skips a directory on PATH and finds the next executable', () => {
    const first = join(root, 'first')
    const second = join(root, 'second')
    mkdirSync(join(first, 'orca-ide'), { recursive: true, mode: 0o755 })
    mkdirSync(second)
    const launcher = join(second, 'orca-ide')
    writeFileSync(launcher, '#!/bin/sh\n', { mode: 0o755 })
    const deps = {
      platform: 'linux' as const,
      env: { ORCA_USER_DATA_PATH: join(root, 'profile'), PATH: [first, second].join(delimiter) }
    }

    expect(resolveServiceCommand(null, deps)).toBe(launcher)
  })
})
