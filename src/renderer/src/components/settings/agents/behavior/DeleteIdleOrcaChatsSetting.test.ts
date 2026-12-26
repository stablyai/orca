import { describe, expect, it, vi } from 'vitest'
import { resolveIdleOrcaChatConfirmation } from './DeleteIdleOrcaChatsSetting'

describe('resolveIdleOrcaChatConfirmation', () => {
  it('prompts when the remote host currently holds a looser retention than the stale cached value', async () => {
    const release = vi.fn()
    const readRemoteHostSettings = vi.fn(() => ({
      result: Promise.resolve({ settings: { deleteIdleOrcaChatsAfterDays: 30 } }),
      release
    }))

    const decision = await resolveIdleOrcaChatConfirmation({
      environmentId: 'env-1',
      cachedDays: 7,
      nextDays: 14,
      readRemoteHostSettings
    })

    expect(decision).toBe('confirm')
    expect(readRemoteHostSettings).toHaveBeenCalledWith('env-1', true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('applies without prompting when the remote host confirms retention is loosened', async () => {
    const release = vi.fn()
    const decision = await resolveIdleOrcaChatConfirmation({
      environmentId: 'env-1',
      cachedDays: 7,
      nextDays: 14,
      readRemoteHostSettings: () => ({
        result: Promise.resolve({ settings: { deleteIdleOrcaChatsAfterDays: 7 } }),
        release
      })
    })

    expect(decision).toBe('apply')
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('applies Never without reading the remote host', async () => {
    const readRemoteHostSettings = vi.fn()
    const decision = await resolveIdleOrcaChatConfirmation({
      environmentId: 'env-1',
      cachedDays: 7,
      nextDays: 0,
      readRemoteHostSettings
    })

    expect(decision).toBe('apply')
    expect(readRemoteHostSettings).not.toHaveBeenCalled()
  })
})
