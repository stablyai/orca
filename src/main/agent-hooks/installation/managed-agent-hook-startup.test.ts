import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { _internals as codexReconcile } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { onAgentHookOutcomes, readAgentHookFailures } from './agent-hook-outcomes'
import { startDesktopAgentHooks } from './managed-agent-hook-startup'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-startup-codex-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CODEX_HOME', '')
  mkdirSync(join(home, '.codex'))
  mkdirSync(join(home, 'bin'))
  vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(home, 'bin', 'codex'))
  vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue(hashes.CODEX_ANSWER_AWAITED)
})

afterEach(() => {
  codexReconcile.resetForTesting()
  hashes._internals.resetForTesting()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  chmodSync(join(home, '.codex'), 0o700)
  rmSync(home, { recursive: true, force: true })
})

/** Runs desktop startup's Codex pass on a profile that selected Codex, and returns its recorded outcome. */
async function startCodex(phase: 'awaiting_launch' | 'settled') {
  const settings: Partial<GlobalSettings> = {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase, selectedHookIds: ['codex'] }
  }
  const recorded = new Promise<void>((resolve) => {
    const off = onAgentHookOutcomes(() => {
      off()
      resolve()
    })
  })
  startDesktopAgentHooks({
    store: {
      profileBornThisLoad: false,
      getSettings: () => settings,
      updateSettingsAndFlush: async () => undefined
    },
    providerMaintenanceReady: Promise.resolve(),
    isPackaged: false,
    installManagedHooks: false,
    isQuitting: () => false,
    resolveCodexAccountHomes: () => [],
    resolveCodexLaunchHome: () => null
  })
  await codexReconcile.settledForTesting()
  await recorded
  return readAgentHookFailures(settings).find(({ status }) => status.agent === 'codex')?.status
}

// First: the outcome map is per process, so later failures would hide this skip.
it('records no failure when the Codex CLI is missing', async () => {
  expect(await startCodex('awaiting_launch')).toBeUndefined()
})

it('records a Codex startup failure after a live hook already settled the profile', async () => {
  writeFileSync(join(home, '.codex', 'hooks.json'), '{ not json')
  expect(await startCodex('settled')).toMatchObject({ agent: 'codex', state: 'error' })
})

it('records the Codex write error with its path', async () => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    return
  }
  writeFileSync(join(home, 'bin', 'codex'), '#!/bin/sh\n', { mode: 0o755 })
  chmodSync(join(home, '.codex'), 0o555)
  const failed = await startCodex('awaiting_launch')
  expect(failed).toMatchObject({ state: 'error', detail: expect.stringContaining('EACCES') })
  expect(failed?.configPath.startsWith(join(home, '.codex'))).toBe(true)
})
