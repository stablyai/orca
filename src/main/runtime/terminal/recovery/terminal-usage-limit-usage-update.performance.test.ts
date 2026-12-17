// Guards #69137: a provider usage-update event does not scan waiting limited panes
// or re-trigger adapter switches across N and 10N rate-limited terminal panes.
import { afterEach, describe, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import SyncDatabase from '../../../sqlite/sync-database'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import {
  detectClaudeTerminalUsageLimit,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

type UsageUpdateEvent = { provider: AutomaticSwitchProvider }

type FakeLimitUsageService = {
  cachedUsageRevision: () => number
  onStateChange: (listener: () => void) => () => void
  onUsageChange: (listener: (updates: readonly UsageUpdateEvent[]) => void) => () => void
  emitUsage: (updates: readonly UsageUpdateEvent[]) => void
}

function createFakeUsageService(): FakeLimitUsageService {
  let revision = 1
  const stateListeners = new Set<() => void>()
  const usageListeners = new Set<(updates: readonly UsageUpdateEvent[]) => void>()
  return {
    cachedUsageRevision: () => revision,
    onStateChange: (listener) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    onUsageChange: (listener) => {
      usageListeners.add(listener)
      return () => usageListeners.delete(listener)
    },
    emitUsage: (updates) => {
      revision += 1
      for (const listener of usageListeners) {
        listener(updates)
      }
      for (const listener of stateListeners) {
        listener()
      }
    }
  }
}

describe('usage update operation-count contract (#69137)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps queue scans and switch calls at zero on a usage update across N and 10N limited panes', async () => {
    vi.useFakeTimers()
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const db = new SyncDatabase(':memory:')
          db.exec('CREATE TABLE hook_rows (pane_key TEXT PRIMARY KEY, payload TEXT NOT NULL)')
          const insertRow = db.prepare(
            'INSERT OR REPLACE INTO hook_rows (pane_key, payload) VALUES (?, ?)'
          )

          const panes: AutomaticSwitchTerminalPane[] = Array.from({ length: size }, (_, i) => ({
            agent: 'claude',
            pty: makePty(`pty-${i}`),
            paneKey: `tab:${i}`,
            session: { key: 'session_id', id: `session-${i}` }
          }))
          const usageService = createFakeUsageService()
          const cooldowns: Record<string, number> = {}
          const mover = new AutomaticPaneMover({
            isSwitchingEnabled: () => true,
            continuesAfterUsageLimit: () => true,
            phaseOf: () => 'done',
            restartRefusalBeforeStop: () => null,
            restartAgentPaneInPlace: async (id) => ({
              ok: true,
              ptyId: `${id}-next`,
              followupAccepted: Promise.resolve(true)
            })
          })
          const adapter: AutomaticSwitchAdapter = {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            stateKey: () => 'k',
            switch: async ({ cuts: [cut] }) => ({
              reasons: [{ cut, reason: 'all-cooling-down' }]
            }),
            terminal: {
              agents: ['claude'],
              resumes: true,
              limit: detectClaudeTerminalUsageLimit,
              panes: async () => panes,
              paneForKey: (key) => panes.find((pane) => pane.paneKey === key) ?? null,
              hostAccount: () => 'a',
              paneAccount: () => 'a',
              noteRestarted: () => {}
            }
          }

          const readHookRow = (paneKey: string): AgentStatusIpcPayload | null => {
            const record = db
              .prepare('SELECT payload FROM hook_rows WHERE pane_key = ?')
              .get(paneKey)
            if (
              typeof record !== 'object' ||
              record === null ||
              !('payload' in record) ||
              typeof record.payload !== 'string'
            ) {
              return null
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows are inserted from AgentStatusIpcPayload JSON in this test.
            const parsed = JSON.parse(record.payload) as AgentStatusIpcPayload
            return parsed
          }

          const deps: TerminalUsageLimitDeps & { usageService: () => FakeLimitUsageService } = {
            adapters: () => new Map([['claude', adapter]]),
            isSwitchingEnabled: () => true,
            paneMover: () => mover,
            hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
            readHookRow,
            phaseOf: () => 'done',
            readCooldowns: () => cooldowns,
            attemptTimeoutMs: 50,
            now: () => NOW,
            usageService: () => usageService
          }
          const trigger = new TerminalUsageLimit(deps)

          const settled: Promise<unknown>[] = []
          for (const pane of panes) {
            const row = makeRow({ paneKey: pane.paneKey, stateStartedAt: NOW - 1000 })
            insertRow.run(pane.paneKey, JSON.stringify(row))
            trigger.observe(movedToDone({ paneKey: pane.paneKey, transition: 'errored' }))
            const outcome = trigger.awaitLimitSwitch(pane.paneKey, NOW - 1000)
            if (outcome) {
              settled.push(outcome)
            }
          }
          await Promise.all(settled)

          io.spy('rpc', adapter, 'switch')
          io.spy('sql', SyncDatabase.prototype, 'prepare', 'exec')
          return { db, trigger, usageService }
        },
        async ({ usageService }) => {
          usageService.emitUsage([{ provider: 'claude' }])
          await vi.advanceTimersByTimeAsync(100)
        },
        {
          n: 10,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ db }) => {
            db.close()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
