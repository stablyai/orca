import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { settledPromptPresenceOptions } from '../../orchestration/mailbox/routing/settled-prompt-presence'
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

function createLeafRecord(): RuntimeLeafRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeTerminalAgentPresence reads only these display/wait fields.
  return {
    tabId: 'tab-1',
    ptyId: 'pty-1',
    paneTitle: null,
    paneTitleUpdatedAt: 0,
    lastOscTitle: null,
    lastOscTitleAt: 0,
    lastAgentStatus: null,
    tailBuffer: [],
    tailPartialLine: '',
    tailPreview: ''
  } as unknown as RuntimeLeafRecord
}

function createPresence(opts: {
  foregroundProcess: () => Promise<string | null>
  confirmForegroundProcess?: () => Promise<string | null>
  inspectProcess?: () => Promise<{
    foregroundProcess: string | null
    verifiedForegroundAgent?: TerminalAgent | null
  }>
  pty?: Partial<RuntimePtyWorktreeRecord>
  leaf?: Partial<RuntimeLeafRecord>
}) {
  const pty = { ...createPlainPtyRecord(), ...opts.pty }
  const liveLeaf = opts.leaf ? { ...createLeafRecord(), ...opts.leaf } : createLeafRecord()
  return new RuntimeTerminalAgentPresence({
    getLivePty: () => (opts.leaf ? null : pty),
    getLiveLeaf: () => liveLeaf,
    getPrimaryLeaf: () => null,
    getTrackedPty: () => pty,
    getTabTitle: () => null,
    getForegroundProcess: () => opts.foregroundProcess(),
    confirmForegroundProcess: () => (opts.confirmForegroundProcess ?? opts.foregroundProcess)(),
    ...(opts.inspectProcess ? { inspectProcess: () => opts.inspectProcess!() } : {}),
    shellProvenInFront: async () => false,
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

  it('ignores stale Step display evidence when the foreground is unverified Smallstep', async () => {
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      pty: {
        title: '✳ Step Code',
        titleUpdatedAt: 10,
        lastAgentStatus: 'working'
      },
      foregroundProcess: async () => 'step',
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null
      })
    })

    await expect(
      presence.isRunning('term-1', { foregroundProcess: 'step', onObservedAgent })
    ).resolves.toBe(false)
    expect(onObservedAgent).not.toHaveBeenCalled()
  })

  it('ignores stale Step metadata on the live leaf path as well', async () => {
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      pty: { foregroundAgent: 'step' },
      leaf: {
        paneTitle: '✳ Step Code',
        paneTitleUpdatedAt: 10,
        lastAgentStatus: 'working'
      },
      foregroundProcess: async () => 'step',
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null
      })
    })

    await expect(presence.isRunning('term-1', { onObservedAgent })).resolves.toBe(false)
    expect(onObservedAgent).not.toHaveBeenCalled()
  })

  it.each([null, 'node', 'wsl.exe'])(
    'keeps tracked Codex title and status running without owner inspection for foreground %s',
    async (foregroundProcess) => {
      const inspectProcess = vi.fn(async () => ({
        foregroundProcess: 'node',
        verifiedForegroundAgent: null
      }))
      const presence = createPresence({
        pty: {
          launchAgent: 'codex',
          title: '⠋ Codex',
          titleUpdatedAt: 10,
          lastAgentStatus: 'working'
        },
        foregroundProcess: async () => foregroundProcess,
        inspectProcess
      })

      await expect(presence.isRunning('term-1', { foregroundProcess })).resolves.toBe(true)
      expect(inspectProcess).not.toHaveBeenCalled()
    }
  )

  it('does not treat Step Code task text in a Claude title as Step identity', async () => {
    const inspectProcess = vi.fn(async () => ({
      foregroundProcess: 'node',
      verifiedForegroundAgent: null
    }))
    const presence = createPresence({
      pty: { title: '✳ Document Step Code', titleUpdatedAt: 10 },
      foregroundProcess: async () => 'node',
      inspectProcess
    })
    await expect(presence.isRunning('term-1')).resolves.toBe(true)
  })

  it('does not let inspection prove a generic agent whose foreground the caller withheld', async () => {
    const presence = createPresence({
      foregroundProcess: async () => 'acli',
      inspectProcess: async () => ({
        foregroundProcess: 'acli',
        verifiedForegroundAgent: null
      })
    })
    await expect(presence.isRunning('term-1', { foregroundProcess: null })).resolves.toBe(false)
  })

  const staleDisplays: Partial<RuntimePtyWorktreeRecord>[] = [
    { title: '⠋ Codex', titleUpdatedAt: 10 },
    { lastAgentStatus: 'idle' }
  ]
  it.each(staleDisplays)(
    'requires verified Step identity for a settled-prompt node wrapper despite stale display %o',
    async (display) => {
      for (const verified of [true, false]) {
        let reported: TerminalAgent | undefined
        const presence = createPresence({
          pty: display,
          foregroundProcess: async () => 'node',
          inspectProcess: async () => ({
            foregroundProcess: 'node',
            verifiedForegroundAgent: verified ? 'step' : null
          })
        })
        const options = settledPromptPresenceOptions(undefined, 'node', (agent) => {
          reported = agent
        })
        await expect(presence.isRunning('term-1', options)).resolves.toBe(verified)
        expect(reported).toBe(verified ? 'step' : undefined)
      }
    }
  )

  it('reports verified Step Code when a Windows-hosted WSL pane hides the guest process', async () => {
    const onObservedAgent = vi.fn()
    const presence = createPresence({
      pty: {
        isWsl: true,
        wslDistro: 'Ubuntu',
        title: '✳ Step Code',
        titleUpdatedAt: 10,
        launchAgent: 'step',
        foregroundAgent: 'step'
      },
      foregroundProcess: async () => 'wsl.exe',
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: 'step'
      })
    })

    await expect(presence.isRunning('term-1', { onObservedAgent })).resolves.toBe(true)
    expect(onObservedAgent).toHaveBeenCalledWith('step')
  })
})
