import { describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  agentCommandFingerprint,
  loadAgentCommandFingerprintKey
} from '../../../native-chat/agent-launch/agent-command-fingerprint'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { RuntimeClientSettingsController } from './runtime-client-settings'

vi.mock('../../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => {
    throw new Error('no userData in this test')
  }
}))

/** The host's settings as its durable write sees them: read, apply, and commit. */
function hostWith(agentCmdOverrides: GlobalSettings['agentCmdOverrides']) {
  let settings: GlobalSettings = { ...getDefaultSettings('/home/user'), agentCmdOverrides }
  const reads = {
    // Its write lands in memory; nothing to flush.
    flushOrThrow: () => {},
    getSettings: () => settings,
    updateSettings: (updates: Partial<GlobalSettings>) => {
      settings = { ...settings, ...updates }
    }
  }
  const store = withDurableRuntimeStore(reads)
  return {
    controller: new RuntimeClientSettingsController(store),
    overrides: () => settings.agentCmdOverrides
  }
}

describe("a host clearing a chat's failed Command", () => {
  it('clears it only while its fingerprint is still the one that failed', async () => {
    await loadAgentCommandFingerprintKey()
    const failed = agentCommandFingerprint('cc --profile work')
    expect(failed).toBe(agentCommandFingerprint('  cc --profile work  '))
    expect(failed).not.toBe(agentCommandFingerprint('cc --profile home'))
    const reset = {
      type: 'command',
      agent: 'claude',
      value: '',
      expectedFingerprint: failed
    } as const

    const same = hostWith({ claude: 'cc --profile work', codex: 'cx' })
    await same.controller.mutateAgentLaunch(reset)
    expect(same.overrides()).toEqual({ codex: 'cx' })

    const newer = hostWith({ claude: 'claude --fixed' })
    await newer.controller.mutateAgentLaunch(reset)
    expect(newer.overrides()).toEqual({ claude: 'claude --fixed' })
  })
})
