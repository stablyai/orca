import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAgentHookConfigPaths } from '../../shared/agent-hook-listener/configuration/agent-hook-types'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { kiroHookService } from './hook-service'
import { getKiroManagedScriptPath } from './hook-settings'
import { getKiroStandaloneHooksFilePath } from './standalone-hook-settings'

describe('KiroHookService.getStatus on V3-only installs', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-kiro-standalone-'))
    homedirMock.mockReturnValue(home)
    vi.stubEnv('KIRO_HOME', join(home, '.kiro'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('keeps a partial standalone hooks file in uninstall scope and reports a missing script', () => {
    kiroHookService.install()
    const standalonePath = getKiroStandaloneHooksFilePath()
    const file = JSON.parse(readFileSync(standalonePath, 'utf-8'))
    writeFileSync(standalonePath, JSON.stringify({ ...file, hooks: file.hooks.slice(1) }))
    unlinkSync(getKiroManagedScriptPath())

    const status = kiroHookService.getStatus()
    expect(status.state).toBe('partial')
    expect(status.managedHooksPresent).toBe(true)
    expect(getAgentHookConfigPaths(status)).toContain(standalonePath)
    expect(status.detail).toContain('Managed hook script missing')
  })
})
