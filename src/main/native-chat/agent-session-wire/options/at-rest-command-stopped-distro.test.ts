import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import * as distroGate from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { AtRestCommandCatalog } from './at-rest-command-catalog'

it("lists a resting chat's commands only while its distro runs", async () => {
  const blocked = vi
    .spyOn(distroGate, 'blockedWslDistroForPath')
    .mockResolvedValue({ distro: 'Ubuntu', state: 'stopped' })
  const scan = vi.fn(async () => ({ commands: [], fromAgent: true }))
  let now = 0
  const stamp = vi.fn(async () => 'same')
  const catalog = new AtRestCommandCatalog({
    label: 'test',
    accepts: () => true,
    resolveWorkspacePath: async () => tmpdir(),
    scan,
    stamp,
    now: () => now
  })
  const record = agentSessionRecordFixture({ sessionId: 'chat' })

  // More refusals than a failing folder is allowed retries.
  for (let read = 0; read < 5; read += 1) {
    await catalog.settled(record, 5_000)
    now += 11_000
  }
  expect(scan).not.toHaveBeenCalled()

  blocked.mockResolvedValue(null)
  await catalog.settled(record, 5_000)
  expect(scan).toHaveBeenCalledOnce()

  blocked.mockResolvedValue({ distro: 'Ubuntu', state: 'stopped' })
  stamp.mockClear()
  await catalog.settled(record, 5_000, true)
  expect(stamp).not.toHaveBeenCalled()
  catalog.dispose()
})
