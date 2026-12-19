import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../../../../terminal/layout/bind-first-pane.test-fixture'
import {
  commitStructuredAgentSessionCreate,
  type PreparedStructuredAgentSessionCreate
} from './structured-agent-session-create'

type SleepEvent = Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }>

function workspaceResolution() {
  return { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
}

async function sleptWorkspace() {
  const { runtime } = setupLayoutOwnerRuntime()
  const resolved = workspaceResolution()
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]]),
    refreshPtyWorktreeRecordsFromController: async () => new Set<string>()
  })
  await runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
  return runtime
}

async function runtimeWithLivePane() {
  const { runtime, store } = setupLayoutOwnerRuntime()
  const resolved = workspaceResolution()
  const live = new Set<string>()
  Object.assign(store, { getAllWorktreeMeta: () => ({}), getWorktreeMeta: () => undefined })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]]),
    refreshPtyWorktreeRecordsFromController: async () => new Set(live)
  })
  const stops = { held: false, release: () => {}, requested: 0 }
  let minted = 0
  runtime.setPtyController({
    spawn: committingSpawn(runtime, async ({ tabId, leafId }) => {
      const id = `pty-${++minted}`
      live.add(id)
      const session = store.getWorkspaceSession()
      const layout = tabId ? session.terminalLayoutsByTabId[tabId] : undefined
      if (tabId && leafId && layout) {
        store.setWorkspaceSession({
          ...session,
          terminalLayoutsByTabId: {
            ...session.terminalLayoutsByTabId,
            [tabId]: { ...layout, ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: id } }
          }
        })
      }
      return { id }
    }),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    stopAndWait: async (ptyId: string) => {
      stops.requested += 1
      if (stops.held) {
        await new Promise<void>((resolve) => (stops.release = resolve))
      }
      live.delete(ptyId)
      await runtime.onPtyExit(ptyId, 0)
      return true
    }
  })
  await runtime.createTerminal(`id:${WORKTREE_ID}`, {})
  return { runtime, stops }
}

function preparedCreate(host: unknown, atRest: boolean): PreparedStructuredAgentSessionCreate {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commit calls only create/attach on the host before these tests stop.
    host: host as unknown as StructuredAgentSessionHost,
    attachParams: {
      envelope: {
        sessionId: 'session-1',
        clientOperationId: 'operation-1',
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: WORKTREE_ID,
        workspaceKind: 'git-worktree'
      },
      provider: 'codex',
      agent: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
      runtimeKind: 'native'
    },
    tab: { workspaceId: WORKTREE_ID, agent: 'codex' },
    ...(atRest ? { atRest: {} } : {})
  }
}

describe('starting a structured chat in a slept workspace', () => {
  it.each(['create', 'attach'] as const)(
    'wakes the committed sleep before the host %ss the chat',
    async (branch) => {
      const runtime = await sleptWorkspace()
      expect(runtime['isWorktreeTerminalSleepHeld'](WORKTREE_ID)).toBe(true)
      const events: SleepEvent[] = []
      const unsubscribe = runtime.onClientEvent((event) => {
        if (event.type === 'worktreeTerminalSleepState') {
          events.push(event)
        }
      })
      let asleepAtHost: boolean | undefined
      const record = async () => {
        asleepAtHost = runtime['isWorktreeTerminalSleepHeld'](WORKTREE_ID)
        return { ok: true as const, value: { sessionId: 'session-1' } }
      }
      const host = {
        create: vi.fn(async () => await record()),
        attach: vi.fn(async () => await record())
      }
      try {
        const result = await commitStructuredAgentSessionCreate({
          runtime,
          caller: { callerKey: 'test' },
          prepared: preparedCreate(host, branch === 'create'),
          activate: false,
          person: 'no-one'
        })

        expect(result).toEqual({ ok: true, value: { sessionId: 'session-1' } })
        expect(host[branch]).toHaveBeenCalledTimes(1)
        expect(asleepAtHost).toBe(false)
        expect(runtime['isWorktreeTerminalSleepHeld'](WORKTREE_ID)).toBe(false)
        expect(events).toContainEqual({
          type: 'worktreeTerminalSleepState',
          worktreeId: WORKTREE_ID,
          generation: 1,
          phase: 'woken',
          ptyIds: [],
          terminalHandles: []
        })
      } finally {
        unsubscribe()
      }
    }
  )

  it('lets a sleep in stopping finish before waking its hold for the chat', async () => {
    const { runtime, stops } = await runtimeWithLivePane()
    stops.held = true
    const sleeping = runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
    await vi.waitFor(() => expect(stops.requested).toBe(1))
    const events: SleepEvent[] = []
    const unsubscribe = runtime.onClientEvent((event) => {
      if (event.type === 'worktreeTerminalSleepState') {
        events.push(event)
      }
    })
    let asleepAtHost: boolean | undefined
    const host = {
      create: vi.fn(async () => {
        asleepAtHost = runtime['isWorktreeTerminalSleepHeld'](WORKTREE_ID)
        return { ok: true as const, value: { sessionId: 'session-1' } }
      }),
      attach: vi.fn()
    }
    const creating = commitStructuredAgentSessionCreate({
      runtime,
      caller: { callerKey: 'test' },
      prepared: preparedCreate(host, true),
      activate: false,
      person: 'no-one'
    })
    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    try {
      expect(host.create).not.toHaveBeenCalled()
      expect(runtime['isWorktreeTerminalSleepHeld'](WORKTREE_ID)).toBe(true)
      expect(events.filter((event) => event.phase === 'woken')).toEqual([])
    } finally {
      stops.release()
    }
    try {
      await sleeping
      const result = await creating

      expect(result).toEqual({ ok: true, value: { sessionId: 'session-1' } })
      expect(asleepAtHost).toBe(false)
      expect(runtime['isWorktreeTerminalSleepHeld'](WORKTREE_ID)).toBe(false)
      expect(events).toContainEqual({
        type: 'worktreeTerminalSleepState',
        worktreeId: WORKTREE_ID,
        generation: 1,
        phase: 'woken',
        ptyIds: ['pty-1'],
        terminalHandles: expect.any(Array)
      })
    } finally {
      unsubscribe()
    }
  })
})
