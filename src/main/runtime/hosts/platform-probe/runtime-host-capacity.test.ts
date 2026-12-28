import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { countActiveHostAgents, readRuntimeHostCapacity } from './runtime-host-capacity'

const NOW = 1_800_000_000_000
const host = {
  platform: 'linux' as const,
  cpuCores: () => 12,
  loadavg: () => [1.4249, 2, 0.555],
  totalmem: () => 32_000,
  freemem: () => 14_000,
  now: () => NOW
}

describe('readRuntimeHostCapacity', () => {
  it('reports the host as a POSIX system measures it', () => {
    expect(readRuntimeHostCapacity(2, host)).toEqual({
      cpuCores: 12,
      loadAvg: [1.42, 2, 0.56],
      memoryTotalBytes: 32_000,
      memoryFreeBytes: 14_000,
      activeAgentCount: 2,
      sampledAt: NOW
    })
  })

  it('reports no load on Windows, whose zeros would read as an idle host', () => {
    const windows = { ...host, platform: 'win32' as const, loadavg: () => [0, 0, 0] }
    expect(readRuntimeHostCapacity(0, windows).loadAvg).toBeNull()
  })

  it('never sends a number JSON or a reader cannot use', () => {
    const broken = {
      ...host,
      cpuCores: () => 0,
      loadavg: () => [Number.NaN, 1, 1],
      freemem: () => 99_000
    }
    expect(readRuntimeHostCapacity(-1, broken)).toMatchObject({
      cpuCores: 1,
      loadAvg: null,
      memoryFreeBytes: 32_000,
      activeAgentCount: 0
    })
  })
})

describe('countActiveHostAgents', () => {
  const row = (paneKey: string, fields: Partial<AgentStatusIpcPayload> = {}) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the count reads only these fields.
    ({
      paneKey,
      state: 'working',
      connectionId: null,
      receivedAt: NOW - 1_000,
      ...fields
    }) as AgentStatusIpcPayload
  const HOUR = 60 * 60 * 1000

  it('counts each unfinished agent on this machine once', () => {
    expect(
      countActiveHostAgents(
        [
          row('working'),
          row('working'),
          row('needs-answer', { state: 'waiting' }),
          row('wsl', { connectionId: 'wsl:Ubuntu' }),
          row('quiet-chat', { receivedAt: NOW - HOUR, structuredHost: 'owned' })
        ],
        NOW
      )
    ).toBe(4)
  })

  it('leaves out agents that finished, went silent, were only restored, or run elsewhere', () => {
    expect(
      countActiveHostAgents(
        [
          row('done', { state: 'done' }),
          row('silent', { receivedAt: NOW - HOUR }),
          row('restored', { restoredUnconfirmed: true }),
          row('resume-only', { providerSessionOnly: true }),
          row('ssh', { connectionId: 'ssh-build-box' }),
          row('chat-without-a-process', { structuredHost: 'held' })
        ],
        NOW
      )
    ).toBe(0)
  })
})
