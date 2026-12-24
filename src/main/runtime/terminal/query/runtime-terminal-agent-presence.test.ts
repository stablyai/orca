import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { RuntimeTerminalAgentPresence } from './runtime-terminal-agent-presence'

function createPlainPtyRecord(ptyId = 'pty-1'): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeTerminalAgentPresence reads only these display/wait fields.
  return {
    ptyId,
    title: null,
    titleUpdatedAt: 0,
    lastOscTitle: null,
    lastOscTitleAt: 0,
    managementTitle: null,
    managementTitleAt: 0,
    launchAgent: null,
    lastAgentStatus: null,
    tailBuffer: '',
    tailPartialLine: '',
    tailPreview: ''
  } as unknown as RuntimePtyWorktreeRecord
}

function createPresence(opts: {
  foregroundProcess: () => Promise<string | null>
  confirmForegroundProcess?: () => Promise<string | null>
  inspectProcess?: () => Promise<{
    foregroundProcess: string | null
    verifiedForegroundAgent?: TerminalAgent | null
  }>
}) {
  const pty = createPlainPtyRecord()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused when getLivePty returns a live record.
  const unusedLeaf = {} as RuntimeLeafRecord
  return new RuntimeTerminalAgentPresence({
    getLivePty: () => pty,
    getLiveLeaf: () => unusedLeaf,
    getPrimaryLeaf: () => null,
    getTrackedPty: () => pty,
    getTabTitle: () => null,
    getForegroundProcess: () => opts.foregroundProcess(),
    confirmForegroundProcess: () => (opts.confirmForegroundProcess ?? opts.foregroundProcess)(),
    ...(opts.inspectProcess ? { inspectProcess: () => opts.inspectProcess!() } : {}),
    getTitleDisplayClear: () => null
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('RuntimeTerminalAgentPresence verified foreground identity', () => {
  it('reports no active agent when a plain terminal runs Smallstep', async () => {
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      foregroundProcess: async () => 'step',
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null
      })
    })

    await expect(presence.isRunning('term-1', { onObservedAgent })).resolves.toBe(false)
    expect(onObservedAgent).not.toHaveBeenCalled()
  })

  it('reports an active agent and observes step when foreground Step Code identity is verified', async () => {
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      foregroundProcess: async () => 'step',
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: 'step'
      })
    })

    await expect(presence.isRunning('term-1', { onObservedAgent })).resolves.toBe(true)
    expect(onObservedAgent).toHaveBeenCalledWith('step')
  })

  it('fails closed when foreground identity verification is unavailable or errors', async () => {
    const onObservedAgent = vi.fn()
    const withoutInspector = createPresence({
      foregroundProcess: async () => 'step'
    })
    await expect(withoutInspector.isRunning('term-1', { onObservedAgent })).resolves.toBe(false)

    const throwingInspector = createPresence({
      foregroundProcess: async () => 'step',
      inspectProcess: async () => {
        throw new Error('inspection failed')
      }
    })
    await expect(throwingInspector.isRunning('term-1', { onObservedAgent })).resolves.toBe(false)
    expect(onObservedAgent).not.toHaveBeenCalled()
  })

  it('enforces identity verification on wrapper retries as well', async () => {
    vi.useFakeTimers()
    let calls = 0
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      foregroundProcess: async () => {
        calls += 1
        return calls === 1 ? 'node' : 'step'
      },
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null
      })
    })

    const pending = presence.isRunning('term-1', { onObservedAgent })
    await vi.advanceTimersByTimeAsync(200)

    await expect(pending).resolves.toBe(false)
    expect(onObservedAgent).not.toHaveBeenCalled()
  })

  it('reinspects verified wrapper identity when the foreground name stays a runtime', async () => {
    vi.useFakeTimers()
    let inspections = 0
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      foregroundProcess: async () => 'node',
      inspectProcess: async () => {
        inspections += 1
        return {
          foregroundProcess: 'node',
          verifiedForegroundAgent: inspections === 1 ? null : 'step'
        }
      }
    })

    const pending = presence.isRunning('term-1', { onObservedAgent })
    await vi.advanceTimersByTimeAsync(200)

    await expect(pending).resolves.toBe(true)
    expect(inspections).toBeGreaterThanOrEqual(2)
    expect(onObservedAgent).toHaveBeenCalledWith('step')
  })
})
