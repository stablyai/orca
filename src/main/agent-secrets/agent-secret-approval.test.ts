import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  systemPreferences: {}
}))

import { decideAgentSecretUse } from './agent-secret-approval'

describe('decideAgentSecretUse', () => {
  it('refuses, instead of throwing, when Orca cannot tell how to ask', async () => {
    const prompt = { touchIdReason: 'let a test sign in', dialog: { message: 'Allow?' } }
    const lookup = () => Promise.reject(new Error('made-up lookup failure'))
    await expect(decideAgentSecretUse(prompt, lookup)).resolves.toEqual({
      allowed: false,
      reason: 'unavailable'
    })
  })
})
