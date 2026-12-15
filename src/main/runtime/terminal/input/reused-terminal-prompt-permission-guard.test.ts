import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

const FIXED_NOW = 1_796_000_000_000
const RESTORED_PANE_KEY = 'tab-restored:11111111-1111-4111-8111-111111111111'
const MOVED_PANE_KEY = 'tab-orig:22222222-2222-4222-8222-222222222222'
const RULE = '─'.repeat(80)
const AGY_IDLE_COMPOSER = `${RULE}\r\n>\r\n${RULE}\r\n? for shortcuts  Gemini 4 Neon · high\r\n`
const APPROVAL_PROMPT = 'Permission required\r\nAllow once  Reject\r\n'
const TURN_START_ECHO = '\x1b[2J\x1b[H\x1b]0;Antigravity working\x07Generating...\r\n'

type RuntimeInternals = {
  registerPty: (ptyId: string, worktreeId: string) => void
  issuePtyHandle: (pty: unknown) => void
  ptysById: Map<
    string,
    {
      ptyId: string
      launchAgent?: string
      incarnationId?: string | null
      waitBlockedAt?: number | null
    }
  >
  handles: Map<string, { runtimeId: string; tabId?: string; leafId?: string }>
  headlessTerminals: Map<string, { writeChain: Promise<void> }>
  restoredOrchestrationAuthorityByPtyId: Map<string, { paneKey?: string }>
}

function makeHookRow(
  overrides: Partial<AgentStatusIpcPayload> & { paneKey: string; state: 'done' | 'blocked' }
): AgentStatusIpcPayload {
  return {
    agentType: 'antigravity',
    connectionId: null,
    prompt: '',
    receivedAt: FIXED_NOW,
    stateStartedAt: FIXED_NOW,
    ...overrides
  }
}

async function createRuntime(deps: ConstructorParameters<typeof OrcaRuntimeService>[2]) {
  let now = FIXED_NOW - 20_000
  const size = { cols: 120, rows: 40 }
  const runtime = new OrcaRuntimeService(undefined, undefined, deps)
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      if (data === '\r') {
        runtime.onPtyData('pty-1', TURN_START_ECHO, ++now)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'agy',
    getSize: () => ({ ...size })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as RuntimeInternals
  internals.registerPty('pty-1', 'wt-1')
  const pty = internals.ptysById.get('pty-1')!
  pty.launchAgent = 'antigravity'
  pty.incarnationId = 'inc-1'
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  const flush = async () => {
    await internals.headlessTerminals.get('pty-1')?.writeChain
  }
  const feed = async (chunk: string, timestamp?: number) => {
    runtime.onPtyData('pty-1', chunk, timestamp ?? ++now)
    await flush()
  }
  return { runtime, internals, pty, handle, size, writes, feed, flush }
}

function createHookStoreDeps() {
  const rowsByPane = new Map<string, AgentStatusIpcPayload[]>()
  const paneKeyByHandle = new Map<string, string>()
  return {
    rowsByPane,
    paneKeyByHandle,
    deps: {
      getAgentStatusSnapshotForPane: (paneKey: string) => rowsByPane.get(paneKey) ?? [],
      getPublicAgentStatusSnapshotForPane: (paneKey: string, terminalHandle?: string | null) => {
        const handlePane = terminalHandle ? paneKeyByHandle.get(terminalHandle) : undefined
        const keys = Array.from(new Set([paneKey, ...(handlePane ? [handlePane] : [])]))
        return keys.flatMap((key) => rowsByPane.get(key) ?? [])
      }
    }
  }
}

describe('reused idle terminal prompt permission guard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('honors a fresh done hook on a restored receipt paneKey and refuses when a fresher permission hook lands there', async () => {
    const store = createHookStoreDeps()
    const ctx = await createRuntime(store.deps)
    try {
      const staleBlockedAt = FIXED_NOW - 10_000
      const doneAt = staleBlockedAt + 5_000
      // Stale blocked text remains in tailBuffer while the visible screen holds plain post-turn text (no composer).
      await ctx.feed(`\x1b[2J\x1b[H${APPROVAL_PROMPT}`, staleBlockedAt)
      await ctx.feed('\x1b[2J\x1b[HTask finished.\r\n', staleBlockedAt + 1_000)
      ctx.pty.waitBlockedAt = staleBlockedAt
      ctx.internals.restoredOrchestrationAuthorityByPtyId.set('pty-1', {
        paneKey: RESTORED_PANE_KEY
      })
      store.rowsByPane.set(RESTORED_PANE_KEY, [
        makeHookRow({
          paneKey: RESTORED_PANE_KEY,
          state: 'done',
          receivedAt: doneAt
        })
      ])
      const sent = await ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Carry out round 2.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-hook-restored-pane',
        withholdSubmitOnDialog: true
      })
      expect(sent.accepted).toBe(true)
      expect(ctx.writes.filter((chunk) => chunk === '\r')).toHaveLength(1)

      // The same restored pane key still carries a real approval to the guard.
      store.rowsByPane.set(RESTORED_PANE_KEY, [
        makeHookRow({
          paneKey: RESTORED_PANE_KEY,
          state: 'blocked',
          receivedAt: FIXED_NOW + 1_000
        })
      ])
      await expect(
        ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Must stay blocked.', {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: 'req-hook-restored-pane-permission',
          withholdSubmitOnDialog: true
        })
      ).rejects.toThrow('agent_prompt_blocked')
    } finally {
      await ctx.runtime.onPtyExit('pty-1', 0)
    }
  })

  it('reads the screen to rule out a restored permission row on the receipt paneKey before judging the prompt', async () => {
    const store = createHookStoreDeps()
    const ctx = await createRuntime(store.deps)
    try {
      await ctx.feed('\x1b[2J\x1b[HTask finished.\r\n')
      // A resized PTY leaves no caught-up grid, so only a screen read can rule the restored dialog out.
      ctx.size.cols = 100
      ctx.internals.restoredOrchestrationAuthorityByPtyId.set('pty-1', {
        paneKey: RESTORED_PANE_KEY
      })
      store.rowsByPane.set(RESTORED_PANE_KEY, [
        makeHookRow({
          paneKey: RESTORED_PANE_KEY,
          state: 'blocked',
          restoredUnconfirmed: true,
          receivedAt: FIXED_NOW - 1_000
        })
      ])
      const sent = await ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Carry out round 2.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-hook-restored-dialog',
        withholdSubmitOnDialog: true
      })
      expect(sent.accepted).toBe(true)
      expect(ctx.writes.filter((chunk) => chunk === '\r')).toHaveLength(1)
    } finally {
      await ctx.runtime.onPtyExit('pty-1', 0)
    }
  })

  it('honors a fresh done hook indexed by terminalHandle and refuses when a permission hook arrives before write', async () => {
    const store = createHookStoreDeps()
    const ctx = await createRuntime(store.deps)
    try {
      const staleBlockedAt = FIXED_NOW - 10_000
      const doneAt = staleBlockedAt + 5_000
      await ctx.feed(`\x1b[2J\x1b[H${APPROVAL_PROMPT}`, staleBlockedAt)
      await ctx.feed('\x1b[2J\x1b[HTask finished.\r\n', staleBlockedAt + 1_000)
      ctx.pty.waitBlockedAt = staleBlockedAt
      store.paneKeyByHandle.set(ctx.handle, MOVED_PANE_KEY)
      store.rowsByPane.set(MOVED_PANE_KEY, [
        makeHookRow({
          paneKey: MOVED_PANE_KEY,
          terminalHandle: ctx.handle,
          state: 'done',
          receivedAt: doneAt
        })
      ])
      const sent = await ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Carry out round 2.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-hook-handle',
        withholdSubmitOnDialog: true
      })
      expect(sent.accepted).toBe(true)
      expect(ctx.writes.filter((chunk) => chunk === '\r')).toHaveLength(1)

      // Deliver a newer permission hook for this handle while the next prompt request is admitting.
      ctx.writes.length = 0
      await ctx.feed(`\x1b[2J\x1b[H${AGY_IDLE_COMPOSER}`, doneAt + 1_000)
      await expect(
        ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Must be blocked.', {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: 'req-hook-real-permission',
          withholdSubmitOnDialog: true,
          beforeWrite: () => {
            store.rowsByPane.set(MOVED_PANE_KEY, [
              makeHookRow({
                paneKey: MOVED_PANE_KEY,
                terminalHandle: ctx.handle,
                state: 'blocked',
                receivedAt: FIXED_NOW + 1_000
              })
            ])
          }
        })
      ).rejects.toThrow('agent_prompt_blocked')
      expect(ctx.writes).toEqual([])
    } finally {
      await ctx.runtime.onPtyExit('pty-1', 0)
    }
  })
})
