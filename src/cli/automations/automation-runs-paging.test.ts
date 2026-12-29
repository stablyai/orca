import { expect, it } from 'vitest'
import { readAllAutomationRuns } from './automation-runs-paging'

it('refuses to report a partial run history as complete when the runtime cycles cursors', async () => {
  const cursors = ['a', 'b', 'a']
  await expect(
    readAllAutomationRuns(
      async () => ({
        id: 'page',
        ok: true,
        result: { runs: [], nextCursor: cursors.shift() ?? null },
        _meta: { runtimeId: 'host' }
      }),
      undefined
    )
  ).rejects.toMatchObject({ code: 'invalid_response' })
})
