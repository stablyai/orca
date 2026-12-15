// #68338: Settings polled a running WSL host's search status untagged, so the poll counted as use
// and the host never idle-stopped (E9). The poll goes out as background; the user's switch does not.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const callRuntimeEnvironment = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ id: 'x', ok: true as const, result: { ok: 1 } }))
)
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment
}))

import { callRuntimeSessionSearch } from './runtime-session-search-call'

function sentOptions(): unknown {
  return callRuntimeEnvironment.mock.calls[0]?.[7]
}

beforeEach(() => {
  callRuntimeEnvironment.mockClear()
})

describe('callRuntimeSessionSearch', () => {
  it('sends the status poll as background, so it is no use of an idle host', async () => {
    await expect(
      callRuntimeSessionSearch('/data', 'wsl:ubuntu', 'aiVault.searchStatus', {})
    ).resolves.toEqual({ ok: 1 })

    expect(callRuntimeEnvironment).toHaveBeenCalledTimes(1)
    expect(sentOptions()).toEqual({ background: true })
  })

  it.each(['aiVault.setSearchEnabled', 'aiVault.searchSessions'])(
    'sends %s untagged, because the user asked for it',
    async (method) => {
      await callRuntimeSessionSearch('/data', 'wsl:ubuntu', method, {})

      expect(callRuntimeEnvironment).toHaveBeenCalledTimes(1)
      expect(sentOptions()).toBeUndefined()
    }
  )
})
