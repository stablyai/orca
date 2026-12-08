import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import {
  agentCommandFingerprint,
  loadAgentCommandFingerprintKey
} from '../../../native-chat/agent-launch/agent-command-fingerprint'
import { RuntimeClientSettingsController } from './runtime-client-settings'

const userData = vi.hoisted(() => {
  const state: { path: string | null } = { path: null }
  return state
})
vi.mock('../../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => {
    if (!userData.path) {
      throw new Error('userData cannot be kept')
    }
    return userData.path
  }
}))

const dirs: string[] = []
afterEach(() => {
  userData.path = null
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A restart of the host: its fingerprint key loaded afresh, and the compare its settings write
 *  runs (inside `mutateAgentLaunch`'s durable mutation) with that key. */
async function restartedHost() {
  vi.resetModules()
  const fingerprints = await import('../../../native-chat/agent-launch/agent-command-fingerprint')
  await fingerprints.loadAgentCommandFingerprintKey()
  return {
    fingerprint: fingerprints.agentCommandFingerprint,
    reset: (saved: string, expectedFingerprint: string | undefined) =>
      fingerprints.comparedAgentLaunchUpdates(
        { agentCmdOverrides: { claude: saved } },
        { type: 'command', agent: 'claude', value: '', expectedFingerprint }
      )
  }
}

/** The host's settings write, as a running host runs it. */
function hostWith(agentCmdOverrides: GlobalSettings['agentCmdOverrides']) {
  let settings: GlobalSettings = { ...getDefaultSettings('/home/user'), agentCmdOverrides }
  const store = withDurableRuntimeStore({
    // Its write lands in memory; nothing to flush.
    flushOrThrow: () => {},
    getSettings: () => settings,
    updateSettings: (updates: Partial<GlobalSettings>) => {
      settings = { ...settings, ...updates }
    }
  })
  return {
    reset: (expectedFingerprint: string | undefined) =>
      new RuntimeClientSettingsController(store).mutateAgentLaunch({
        type: 'command',
        agent: 'claude',
        value: '',
        expectedFingerprint
      }),
    overrides: () => settings.agentCmdOverrides
  }
}

function keptUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-command-key-'))
  dirs.push(dir)
  userData.path = dir
  return dir
}

describe("a host clearing a chat's failed Command", () => {
  it('clears it only while its fingerprint is still the one that failed', async () => {
    keptUserData()
    await loadAgentCommandFingerprintKey()
    const failed = agentCommandFingerprint('cc --profile work')
    expect(failed).toBe(agentCommandFingerprint('  cc --profile work  '))
    expect(failed).not.toBe(agentCommandFingerprint('cc --profile home'))

    const same = hostWith({ claude: 'cc --profile work', codex: 'cx' })
    await same.reset(failed)
    expect(same.overrides()).toEqual({ codex: 'cx' })

    const newer = hostWith({ claude: 'claude --fixed' })
    await newer.reset(failed)
    expect(newer.overrides()).toEqual({ claude: 'claude --fixed' })
  })

  it('verifies a failure from before a restart with the key it kept', async () => {
    keptUserData()
    const failed = (await restartedHost()).fingerprint('cc')
    expect((await restartedHost()).reset('cc', failed)).toEqual({ agentCmdOverrides: {} })
  })

  it('replaces a damaged key, then keeps verifying across restarts', async () => {
    const dir = keptUserData()
    writeFileSync(join(dir, 'agent-command-fingerprint.key'), 'not a key')
    const failed = (await restartedHost()).fingerprint('cc')
    expect(readFileSync(join(dir, 'agent-command-fingerprint.key'), 'utf8')).toMatch(
      /^[0-9a-f]{64}$/
    )
    expect((await restartedHost()).reset('cc', failed)).toEqual({ agentCmdOverrides: {} })
  })

  it('refuses, and never claims a change, when a key that could not be kept made the fingerprint', async () => {
    const failed = (await restartedHost()).fingerprint('cc')
    const restarted = await restartedHost()
    expect(() => restarted.reset('cc', failed)).toThrow('agent_command_fingerprint_unverifiable')
  })
})
