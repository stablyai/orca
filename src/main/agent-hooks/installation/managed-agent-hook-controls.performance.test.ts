import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { installManagedAgentHooks } from './managed-agent-hook-controls'

let testHome = ''

beforeEach(() => {
  testHome = mkdtempSync(join(tmpdir(), 'orca-hook-controls-perf-'))
  vi.stubEnv('HOME', testHome)
  vi.stubEnv('USERPROFILE', testHome)
  vi.stubEnv('XDG_CONFIG_HOME', join(testHome, '.config'))
  vi.stubEnv('APPDATA', join(testHome, 'AppData', 'Roaming'))
  vi.stubEnv('LOCALAPPDATA', join(testHome, 'AppData', 'Local'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  if (testHome) {
    rmSync(testHome, { recursive: true, force: true })
    testHome = ''
  }
})

// #73754: command starts and managed passes repeatedly scanned duplicate saved IDs.
it.each([100, 1000])(
  'reads a %i-entry selection once across commands and managed passes',
  async (size) => {
    let reads = 0
    const selectedHookIds = new Proxy(
      Array.from({ length: size }, (): AgentHookWriteTarget => 'pi'),
      {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            reads++
          }
          return Reflect.get(target, key, receiver)
        }
      }
    )
    const settings = {
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
    } satisfies NonNullable<Parameters<typeof installManagedAgentHooks>[0]>
    expect(isAgentStatusHooksEnabledForAgent(settings, 'opencode')).toBe(false)
    expect(isAgentStatusHooksEnabledForAgent(settings, 'opencode2')).toBe(false)
    expect(await installManagedAgentHooks(settings)).toEqual([])
    expect(await installManagedAgentHooks(settings)).toEqual([])
    expect(reads).toBe(size)
  }
)
