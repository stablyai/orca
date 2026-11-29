import { describe, expect, it, vi } from 'vitest'

import { preserveStateBeforeUpdateRestart } from './update-restart-preservation'

describe('preserveStateBeforeUpdateRestart', () => {
  it('continues when the final checkpoint flush rejects, so update install is not aborted', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = {
      flushPendingOrThrowAsync: vi.fn().mockRejectedValue(new Error('disk full'))
    }

    await expect(
      preserveStateBeforeUpdateRestart({ codexRuntimeHome: null, store })
    ).resolves.toBeUndefined()
    expect(store.flushPendingOrThrowAsync).toHaveBeenCalledWith({ fullCheckpoint: true })
  })

  it('still resolves when the checkpoint succeeds', async () => {
    const store = { flushPendingOrThrowAsync: vi.fn().mockResolvedValue(undefined) }

    await expect(
      preserveStateBeforeUpdateRestart({ codexRuntimeHome: null, store })
    ).resolves.toBeUndefined()
  })
})
