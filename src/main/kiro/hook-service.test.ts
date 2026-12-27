import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BYTE_ORDER_MARK } from '../../shared/text/byte-order-mark'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { kiroHookService } from './hook-service'

describe('KiroHookService with agent files saved with a UTF-8 BOM', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-kiro-hooks-'))
    homedirMock.mockReturnValue(home)
    vi.stubEnv('KIRO_HOME', join(home, '.kiro'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('preserves user content across remove, install and remove', () => {
    const agentsDir = join(home, '.kiro', 'agents')
    const agentPath = join(agentsDir, 'custom.json')
    const backupPath = `${agentPath}.bak`
    const userHook = { command: 'echo done' }
    const userConfig = { name: 'custom', tools: ['read'], hooks: { stop: [userHook] } }
    const original = `${BYTE_ORDER_MARK}${JSON.stringify(userConfig)}`
    mkdirSync(agentsDir, { recursive: true })
    writeFileSync(agentPath, original)

    kiroHookService.remove()
    expect(readFileSync(agentPath, 'utf-8')).toBe(original)
    expect(existsSync(backupPath)).toBe(false)

    expect(kiroHookService.install().state).toBe('installed')
    const installed = readFileSync(agentPath, 'utf-8')
    expect(JSON.parse(installed)).toMatchObject({
      name: 'custom',
      tools: ['read'],
      hooks: { stop: [userHook, { command: expect.stringContaining('kiro-hook') }] }
    })
    expect(readFileSync(backupPath, 'utf-8')).toBe(original)

    writeFileSync(agentPath, `${BYTE_ORDER_MARK}${installed}`)
    expect(kiroHookService.remove().managedHooksPresent).toBe(false)
    expect(JSON.parse(readFileSync(agentPath, 'utf-8'))).toEqual(userConfig)
  })
})
