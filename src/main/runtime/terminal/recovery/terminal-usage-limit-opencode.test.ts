import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHookListenerState } from '../../../../shared/agent-hook-listener/listener-state'
import { normalizeOpenCodeFamilyEvent } from '../../../../shared/agent-hook-listener/providers/opencode-family/opencode-family-events'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { writeSecureFile } from '../../../../shared/secure-storage/secure-file'
import { createManagedDataSwitchAdapter } from '../../../managed-data-accounts/automatic-managed-data-account-switch'
import {
  commitManagedDataPaneProfile,
  forgetManagedDataPaneProfile,
  managedDataPaneProfile,
  noteManagedDataLaunchProfile
} from '../../../managed-data-accounts/managed-data-pane-profiles'
import { ManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createManagedDataAutomaticTerminalAdapter } from '../../session-lifecycle/projection/managed-data-automatic-terminal-adapter'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  detectOpenCodeTerminalUsageLimit,
  detectTerminalUsageLimit
} from './terminal-usage-limit-detect'
import { terminalRequestError } from '../../orchestration/workers/turn-stops/terminal-request-error'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const D = '44444444-4444-4444-8444-444444444444'
const NOW = Date.UTC(2026, 11, 12, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'
const PTY_ID = 'pty-opencode-1'

let root: string
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  root = mkdtempSync(join(tmpdir(), 'orca-opencode-terminal-limit-'))
  for (const id of [A, B, C, D]) {
    mkdirSync(join(root, 'opencode', id, 'data'), { recursive: true })
  }
  writeSecureFile(
    join(root, 'opencode', 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: A, label: 'Work', integrations: [], createdAt: 0 },
        { id: B, label: 'Personal', integrations: [], createdAt: 1 },
        { id: C, label: 'Team', integrations: [], createdAt: 2 },
        { id: D, label: 'Spare', integrations: [], createdAt: 3 }
      ],
      activeAccountId: A
    })
  )
})
afterEach(() => {
  vi.useRealTimers()
  forgetManagedDataPaneProfile(PTY_ID)
  forgetManagedDataPaneProfile(`${PTY_ID}-2`)
  forgetManagedDataPaneProfile(`${PTY_ID}-3`)
  forgetManagedDataPaneProfile(`${PTY_ID}-4`)
  rmSync(root, { recursive: true, force: true })
})

/** The row Orca keeps for the Idle an OpenCode plugin posts after a failed root turn. */
function rowFromPlugin(
  fields: Record<string, unknown>,
  paneKey = PANE_KEY,
  source: 'opencode' | 'opencode2' = 'opencode2'
): AgentStatusIpcPayload {
  const parsed = normalizeOpenCodeFamilyEvent(
    source,
    createHookListenerState(),
    'SessionIdle',
    '',
    paneKey,
    { root_state: 'done', ...fields }
  )!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trigger reads only these row fields.
  return {
    ...parsed,
    paneKey,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: parsed.mainAgent!.stateStartedAt
  } as AgentStatusIpcPayload
}

type LimitedPane = { paneKey: string; ptyId: string; row: AgentStatusIpcPayload }

async function runTurnEnds(
  panes: { pane: LimitedPane; launchedOn: string | null | undefined }[],
  failFirstLaunchHome = false,
  readLater?: number
) {
  for (const { pane, launchedOn } of panes) {
    // undefined: no launch was recorded, as after a relaunch.
    if (launchedOn !== undefined) {
      noteManagedDataLaunchProfile(pane.ptyId, { provider: 'opencode', accountId: launchedOn })
      commitManagedDataPaneProfile(pane.ptyId, false)
    }
  }
  const byKey = new Map(panes.map(({ pane }) => [pane.paneKey, pane]))
  const service = new ManagedDataAccountService(root)
  const select = vi.spyOn(service, 'select')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only these settings.
  let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
  const ptyOf = (paneKey: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only pane identity and liveness.
    ({
      ptyId: byKey.get(paneKey)!.ptyId,
      paneKey,
      connectionId: null,
      connected: true
    }) as RuntimePtyWorktreeRecord
  const terminal = createManagedDataAutomaticTerminalAdapter(
    'opencode',
    ['opencode', 'opencode2'],
    detectOpenCodeTerminalUsageLimit,
    {
      getPtyRecordForPaneKey: ptyOf,
      paneOfPty: (pty) => ({ paneKey: pty?.paneKey ?? null }),
      getAgentStatusRowsForPane: (paneKey) => [byKey.get(paneKey)!.row],
      snapshotAgyHostPtys: () => [...byKey.keys()].map(ptyOf)
    },
    () => service
  )
  const adapter = createManagedDataSwitchAdapter('opencode', 'OpenCode', {
    settings: () => settings,
    saveState: (patch) => {
      settings = { ...settings, ...patch }
    },
    service: () => service,
    stateKey: () => '',
    now: Date.now,
    terminal
  })
  const restart = vi.fn()
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([['opencode', adapter]]),
    paneMover: () =>
      new AutomaticPaneMover({
        isSwitchingEnabled: () => true,
        phaseOf: () => 'done',
        restartRefusalBeforeStop: () => null,
        restartAgentPaneInPlace: restart
      }),
    hostLaunchHome: async () => {
      if (failFirstLaunchHome) {
        failFirstLaunchHome = false
        throw new Error('launch home unreadable')
      }
      return { kind: 'opencode', locator: { kind: 'managed', managedProfileId: A } }
    },
    readHookRow: (paneKey) => byKey.get(paneKey)?.row ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => settings.accountCooldowns?.opencode,
    now: Date.now
  })
  for (const { pane } of panes) {
    trigger.observe({
      kind: 'moved',
      paneKey: pane.paneKey,
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      from: 'working',
      to: 'done',
      at: NOW,
      transition: 'errored'
    })
  }
  const read = (pane: LimitedPane) =>
    trigger.awaitLimitSwitch(pane.paneKey, pane.row.stateStartedAt)
  const outcomes = await Promise.all(
    panes.map(({ pane }, i) => (i === readLater ? null : read(pane)))
  )
  if (readLater !== undefined) {
    // A worker's report reads its verdict after later stops settled.
    outcomes[readLater] = await read(panes[readLater].pane)
  }
  return {
    outcomes,
    selects: select.mock.calls.length,
    active: service.list('opencode').activeAccountId,
    cooldownA: settings.accountCooldowns?.opencode?.[A],
    restarts: restart.mock.calls.length
  }
}

async function runTurnEnd(row: AgentStatusIpcPayload, launchedOn: string | null | undefined) {
  const { outcomes, ...rest } = await runTurnEnds([
    { pane: { paneKey: PANE_KEY, ptyId: PTY_ID, row }, launchedOn }
  ])
  return { outcome: outcomes[0], ...rest }
}

it.each([
  ['provider.rate-limit', {}, A, true],
  ['provider.quota', {}, A, true],
  ['provider.quota', { root_turn_error_status: 402 }, A, false],
  ['provider.transport', {}, A, false],
  ['MessageAbortedError', {}, A, false],
  ['provider.rate-limit', {}, undefined, false],
  ['provider.rate-limit', {}, null, false],
  ['provider.rate-limit', {}, B, false]
] as const)(
  '%s %o on a pane launched on %s switches only for a typed limit on the active profile',
  async (errorName, extra, launchedOn, switches) => {
    const resetsAt = NOW + 2 * 60 * 60_000
    const row = rowFromPlugin({
      root_turn_error_name: errorName,
      root_turn_error_resets_at: resetsAt,
      ...extra
    })
    const result = await runTurnEnd(row, launchedOn)
    expect(result.restarts).toBe(0)
    if (switches) {
      expect(result).toMatchObject({ selects: 1, active: B, cooldownA: resetsAt })
      expect(result.outcome).toEqual({
        outcome: 'unmoved',
        reasonText: 'This worker stays on Work. New workers use Personal.'
      })
    } else if (launchedOn === B) {
      // A pane left on a profile the selection already moved off stays there and says so.
      expect(result).toMatchObject({ selects: 0, active: A, cooldownA: undefined })
      expect(result.outcome).toEqual({
        outcome: 'unmoved',
        reasonText: 'This worker stays on Personal. New workers use Work.'
      })
    } else {
      expect(result).toMatchObject({ selects: 0, active: A, cooldownA: undefined })
      // A stop that is no limit leaves no verdict for a report or alert to read.
      if (
        errorName === 'provider.transport' ||
        errorName === 'MessageAbortedError' ||
        'root_turn_error_status' in extra
      ) {
        expect(result.outcome).toBeNull()
      }
    }
  }
)

it('a pane on a left profile neither answers nor blocks a limit on the active profile', async () => {
  const limit = {
    root_turn_error_name: 'provider.rate-limit',
    root_turn_error_resets_at: NOW + 3_600_000
  }
  const left = {
    paneKey: 'tab-2:leaf-1',
    ptyId: `${PTY_ID}-2`,
    row: rowFromPlugin(limit, 'tab-2:leaf-1')
  }
  const active = { paneKey: PANE_KEY, ptyId: PTY_ID, row: rowFromPlugin(limit) }
  const result = await runTurnEnds([
    { pane: left, launchedOn: B },
    { pane: active, launchedOn: A }
  ])
  expect(result).toMatchObject({ selects: 1, active: C, restarts: 0 })
  expect(result.outcomes).toEqual([
    { outcome: 'unmoved', reasonText: 'This worker stays on Personal. New workers use Work.' },
    { outcome: 'unmoved', reasonText: 'This worker stays on Work. New workers use Team.' }
  ])
})

it('limits on two left profiles never use up the active profile pane switch', async () => {
  const limit = {
    root_turn_error_name: 'provider.rate-limit',
    root_turn_error_resets_at: NOW + 3_600_000
  }
  const pane = (n: number) => ({
    paneKey: `tab-${n}:leaf-1`,
    ptyId: n === 1 ? PTY_ID : `${PTY_ID}-${n}`,
    row: rowFromPlugin(limit, `tab-${n}:leaf-1`)
  })
  const result = await runTurnEnds([
    { pane: pane(2), launchedOn: B },
    { pane: pane(3), launchedOn: C },
    { pane: pane(1), launchedOn: A }
  ])
  expect(result).toMatchObject({ selects: 1, active: D, restarts: 0 })
  expect(result.outcomes[2]).toEqual({
    outcome: 'unmoved',
    reasonText: 'This worker stays on Work. New workers use Spare.'
  })
})

it('a failed switch for a left profile pane does not abandon the active profile switch', async () => {
  const limit = {
    root_turn_error_name: 'provider.rate-limit',
    root_turn_error_resets_at: NOW + 3_600_000
  }
  const left = {
    paneKey: 'tab-2:leaf-1',
    ptyId: `${PTY_ID}-2`,
    row: rowFromPlugin(limit, 'tab-2:leaf-1')
  }
  const active = { paneKey: PANE_KEY, ptyId: PTY_ID, row: rowFromPlugin(limit) }
  const result = await runTurnEnds(
    [
      { pane: left, launchedOn: B },
      { pane: active, launchedOn: A }
    ],
    true
  )
  expect(result).toMatchObject({ selects: 1, active: B, restarts: 0 })
  expect(result.outcomes[1]).toEqual({
    outcome: 'unmoved',
    reasonText: 'This worker stays on Work. New workers use Personal.'
  })
})

it('OpenCode and OpenCode 2 stops on one profile rotate once and each keep their own reset', async () => {
  const later = NOW + 4 * 3_600_000
  const pane = (n: number, source: 'opencode' | 'opencode2', resetsAt: number) => ({
    paneKey: `tab-${n}:leaf-1`,
    ptyId: n === 1 ? PTY_ID : `${PTY_ID}-${n}`,
    row: rowFromPlugin(
      { root_turn_error_name: 'provider.quota', root_turn_error_resets_at: resetsAt },
      `tab-${n}:leaf-1`,
      source
    )
  })
  const result = await runTurnEnds([
    { pane: pane(1, 'opencode', NOW + 3_600_000), launchedOn: A },
    { pane: pane(2, 'opencode2', later), launchedOn: A }
  ])
  expect(result).toMatchObject({ selects: 1, active: B, cooldownA: later, restarts: 0 })
  const stays = {
    outcome: 'unmoved',
    reasonText: 'This worker stays on Work. New workers use Personal.'
  }
  expect(result.outcomes).toEqual([stays, stays])
})

it('a worker verdict read after many later stops is still there', async () => {
  const limit = {
    root_turn_error_name: 'provider.rate-limit',
    root_turn_error_resets_at: NOW + 3_600_000
  }
  const panes = Array.from({ length: 70 }, (_, n) => ({
    pane: {
      paneKey: `tab-${n + 1}:leaf-1`,
      ptyId: n === 0 ? PTY_ID : `${PTY_ID}-${n + 1}`,
      row: rowFromPlugin(limit, `tab-${n + 1}:leaf-1`)
    },
    launchedOn: A
  }))
  try {
    const result = await runTurnEnds(panes, false, 0)
    expect(result.outcomes[0]).toEqual({
      outcome: 'unmoved',
      reasonText: 'This worker stays on Work. New workers use Personal.'
    })
  } finally {
    for (const { pane } of panes) {
      forgetManagedDataPaneProfile(pane.ptyId)
    }
  }
})

it('a Devin stop never reads as a usage limit, whatever its text says', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a Devin hook row carries only these fields.
  const row = {
    agentType: 'devin',
    state: 'done',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW - 1000,
    lastAssistantMessage: "You've hit your usage limit. Your quota resets in 2 hours.",
    mainAgent: { state: 'done', stateStartedAt: NOW - 1000 }
  } as AgentStatusIpcPayload
  const service = new ManagedDataAccountService(root)
  const select = vi.spyOn(service, 'select')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only these settings.
  const settings = { automaticAccountSwitching: true } as AccountSwitchSettings
  const devin = createManagedDataSwitchAdapter('devin', 'Devin', {
    settings: () => settings,
    saveState: () => {},
    service: () => service,
    stateKey: () => '',
    now: Date.now
  })
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([['devin', devin]]),
    paneMover: () => {
      throw new Error('a Devin stop must not reach the mover')
    },
    hostLaunchHome: async () => null,
    readHookRow: () => row,
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: Date.now
  })
  trigger.observe({
    kind: 'moved',
    paneKey: PANE_KEY,
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    from: 'working',
    to: 'done',
    at: NOW,
    transition: 'turn-finished'
  })
  expect(detectTerminalUsageLimit(row, NOW)).toBeNull()
  expect(trigger.classifyLimit(row, NOW)).toBeNull()
  expect(trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)).toBeNull()
  expect(terminalRequestError(row, { adapterLimit: trigger.classifyLimit(row, NOW) })).toBeNull()
  expect(select).not.toHaveBeenCalled()
})

it('a worker limited while every profile cools is not promised a continue', async () => {
  const limit = {
    root_turn_error_name: 'provider.rate-limit',
    root_turn_error_resets_at: NOW + 3_600_000
  }
  const pane = (n: number) => ({
    paneKey: `tab-${n}:leaf-1`,
    ptyId: n === 1 ? PTY_ID : `${PTY_ID}-${n}`,
    row: rowFromPlugin(limit, `tab-${n}:leaf-1`)
  })
  // B, C and D are already left and cooling; A is the last usable profile.
  const result = await runTurnEnds([
    { pane: pane(2), launchedOn: B },
    { pane: pane(3), launchedOn: C },
    { pane: pane(4), launchedOn: D },
    { pane: pane(1), launchedOn: A }
  ])
  expect(result).toMatchObject({ selects: 0, active: A })
  expect(result.outcomes[3]).toEqual({
    outcome: 'unmoved',
    reasonText: 'All saved OpenCode accounts are out of usage.'
  })
})

it.each([
  ['anthropic/claude-model', { selects: 1, active: C }],
  // Unnamed, the turn could have used either login; no other profile has both.
  [undefined, { selects: 0, active: A }]
] as const)(
  'a limited terminal (model %s) only moves to a profile with the login it used',
  async (model, expected) => {
    writeSecureFile(
      join(root, 'opencode', 'accounts.json'),
      JSON.stringify({
        accounts: [
          { id: A, label: 'Work', integrations: ['anthropic', 'openai'], createdAt: 0 },
          { id: B, label: 'Personal', integrations: ['openai'], createdAt: 1 },
          { id: C, label: 'Team', integrations: ['anthropic'], createdAt: 2 }
        ],
        activeAccountId: A
      })
    )
    const row = rowFromPlugin({
      root_turn_error_name: 'provider.rate-limit',
      root_turn_error_resets_at: NOW + 3_600_000,
      ...(model ? { root_model: model } : {})
    })
    expect(await runTurnEnd(row, A)).toMatchObject({ ...expected, restarts: 0 })
  }
)

it('a launch keeps its profile while many other spawns prepare at once', () => {
  const ids = Array.from({ length: 70 }, (_, n) => `${PTY_ID}-spawn-${n}`)
  try {
    for (const id of ids) {
      noteManagedDataLaunchProfile(id, { provider: 'opencode', accountId: A })
    }
    commitManagedDataPaneProfile(ids[0], false)
    expect(managedDataPaneProfile(ids[0])).toEqual({ provider: 'opencode', accountId: A })
  } finally {
    for (const id of ids) {
      forgetManagedDataPaneProfile(id)
    }
  }
})
