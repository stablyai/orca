import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as shutdown from '../../../host/host-shutdown-state'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { HostAccountMutationQueue } from '../../../providers/accounts/host-account-mutation-queue'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../providers/accounts/automatic-account-switch'
import { makeCodexAccounts } from '../../../providers/accounts/automatic-switch.test-fixture'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { makePty, NOW, makeRow, movedToDone, PANE_KEY } from './terminal-usage-limit.test-fixture'

it.each([14, 20, 40, 'quit'] as const)(
  'revisits only the refused stop after a batch (%s)',
  async (seconds) => {
    const root = mkdtempSync(join(tmpdir(), 'move-stop-'))
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const settings = getDefaultSettings(root)
      settings.codexManagedAccounts = makeCodexAccounts(root, ['a', 'b'])
      settings.automaticAccountSwitching = true
      settings.codexShareHistoryAcrossAccounts = true
      settings.providerAccountOrder = { codex: ['a', 'b'] }
      const select = (id: string) => {
        settings.activeCodexManagedAccountId = id
        settings.activeCodexManagedAccountIdsByRuntime = { host: id, wsl: {} }
      }
      select('a')
      const hostAccount = () => settings.activeCodexManagedAccountId
      const hostHome = async () => ({
        variable: 'CODEX_HOME' as const,
        path: settings.codexManagedAccounts!.find((a) => a.id === hostAccount())!.managedHomePath
      })
      const store = {
        getSettings: () => settings,
        updateSettings: (patch: Partial<typeof settings>) => Object.assign(settings, patch)
      }
      const queue = new HostAccountMutationQueue('codex', store)
      let pane: AutomaticSwitchTerminalPane = {
        agent: 'codex',
        paneKey: PANE_KEY,
        pty: makePty(),
        session: {
          key: 'session_id',
          id: 'conversation',
          transcriptPath: join((await hostHome()).path, 'projects', 'conversation.jsonl')
        }
      }
      let paneAccount: string | null | undefined = 'a'
      let attempts = 0
      const requested = Promise.withResolvers<void>()
      const adapter: AutomaticSwitchAdapter = {
        provider: 'codex',
        label: 'Codex',
        idle: queue.idle,
        after: () => 0,
        stateKey: () => '',
        terminal: {
          agents: ['codex'],
          resumes: true,
          limit: () => ({ resetsAt: NOW + 3600000 }),
          panes: async () => [pane],
          paneForKey: () => pane,
          paneAccount: () => paneAccount,
          hostAccount,
          paneStillMoves: () => true,
          noteRestarted: (_, id) => {
            paneAccount = id
          }
        },
        switch: (input) => {
          attempts++
          return switchAccountAfterLimit(
            { ...input, provider: 'codex' },
            {
              settings: store.getSettings,
              saveState: store.updateSettings,
              lane: MANAGED_ACCOUNT_LANES.codex,
              rateLimits: null,
              launchEnv: () => ({}),
              launchHome: hostHome,
              hostLaunchHome: hostHome,
              transcript: async () => undefined,
              canPrepare: queue.idle,
              now: Date.now,
              select: (id, commit) => {
                requested.resolve()
                return queue.automaticSwitchIfIdle(async (idle) => {
                  commit(idle)
                  select(id)
                  return { activeAccountId: id }
                })
              }
            }
          )
        }
      }
      const mover = new AutomaticPaneMover({
        isSwitchingEnabled: () => true,
        continuesAfterUsageLimit: () => true,
        phaseOf: () => 'done',
        restartRefusalBeforeStop: () => null,
        restartAgentPaneInPlace: async () => {
          pane = { ...pane, pty: makePty('new') }
          return {
            ok: true,
            ptyId: 'new',
            followupAccepted: Promise.resolve(true)
          }
        }
      })
      const done = Promise.withResolvers<void>()
      const batch = queue.runMoves(() => done.promise)
      const row = makeRow({ agentType: 'codex' })
      const trigger = new TerminalUsageLimit({
        isSwitchingEnabled: () => true,
        adapters: () => new Map([['codex', adapter]]),
        paneMover: () => mover,
        hostLaunchHome: hostHome,
        readHookRow: () => row,
        phaseOf: () => 'done',
        readCooldowns: () => settings.accountCooldowns?.codex,
        now: Date.now
      })
      const stop = () => trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
      try {
        trigger.observe(movedToDone())
        await requested.promise
        if (seconds === 'quit') {
          vi.spyOn(shutdown, 'isHostStoppingOrShuttingDown').mockReturnValue(true)
        } else {
          await vi.advanceTimersByTimeAsync(seconds * 1000)
          expect(await stop()).toEqual({ outcome: 'unmoved', mayContinue: true })
        }
        expect(hostAccount()).toBe('a')
        await vi.advanceTimersByTimeAsync(0)
      } finally {
        done.resolve()
        await batch
      }
      if (seconds === 'quit') {
        expect(attempts).toBe(1)
        expect(paneAccount).toBe('a')
      } else {
        await vi.waitFor(() => expect(hostAccount()).toBe('b'))
        await vi.waitFor(() => expect(paneAccount).toBe('b'))
        expect(await stop()).toEqual({ outcome: 'moved', continued: true })
        expect(attempts).toBe(2)
      }
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
