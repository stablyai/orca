import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { commitAgentLaunchMutation } from './runtime-agent-launch-mutation'

describe('commitAgentLaunchMutation', () => {
  it('refuses an edit the host cannot take without failing the durable write', async () => {
    let stored: GlobalSettings = getDefaultSettings('/home/user')
    let writerFrozen = false
    const store = {
      getSettings: () => stored,
      updateSettings: (updates: Partial<GlobalSettings>) => (stored = { ...stored, ...updates }),
      // As the profile writer does: a callback that throws freezes every later save.
      runDurableMutation: <T>(mutate: () => { value: T }) => {
        try {
          return Promise.resolve(mutate().value)
        } catch (error) {
          writerFrozen = true
          return Promise.reject(error)
        }
      }
    }
    const before = stored

    await expect(
      commitAgentLaunchMutation(store, { type: 'permissions', mode: 'auto', agent: 'aider' })
    ).rejects.toThrow('This agent does not support automatic permission review')
    expect(writerFrozen).toBe(false)
    expect(stored).toBe(before)
  })
})
