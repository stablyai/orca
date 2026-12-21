// @vitest-environment happy-dom
// A stopped WSL distro is no empty review thread: the panel must get the refusal and show Refresh.
import { afterEach, expect, it, vi } from 'vitest'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { createTestStore } from '../../testing/app-store-test-fixture'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('rejects a refused comments read with nothing cached instead of answering no comments', async () => {
  const refusal = new Error(
    `Error invoking remote method 'gh:prComments': Error: ${wslDistroStoppedMessage('Ubuntu')}`
  )
  vi.stubGlobal('api', {
    ...window.api,
    gh: { ...window.api?.gh, prComments: vi.fn().mockRejectedValue(refusal) }
  })

  await expect(createTestStore().getState().fetchPRComments('/repo', 7, {})).rejects.toBe(refusal)
})
