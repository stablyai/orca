import { expect, it } from 'vitest'
import { prepareAcpListingLaunchAccount } from './acp-listing-account'

it('releases a cancelled listing while the shared broker startup is still pending', async () => {
  const start = Promise.withResolvers<void>()
  const controller = new AbortController()
  controller.abort(new Error('listing cancelled'))
  await expect(
    prepareAcpListingLaunchAccount(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies only startSharedProcess read by this path.
        spec: { startSharedProcess: () => start.promise } as never,
        env: {}
      },
      () => {},
      controller.signal
    )
  ).rejects.toThrow('listing cancelled')
  start.resolve()
})
