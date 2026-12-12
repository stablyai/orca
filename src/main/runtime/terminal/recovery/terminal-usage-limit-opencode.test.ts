import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHookListenerState } from '../../../../shared/agent-hook-listener/listener-state'
import { normalizeOpenCodeFamilyEvent } from '../../../../shared/agent-hook-listener/providers/opencode-family/opencode-family-events'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { writeSecureFile } from '../../../../shared/secure-storage/secure-file'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { createManagedDataSwitchAdapter } from '../../../managed-data-accounts/automatic-managed-data-account-switch'
import {
  commitManagedDataPaneProfile,
  forgetManagedDataPaneProfile,
  noteManagedDataLaunchProfile
} from '../../../managed-data-accounts/managed-data-pane-profiles'
import { ManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createManagedDataAutomaticTerminalAdapter } from '../../session-lifecycle/projection/managed-data-automatic-terminal-adapter'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { detectOpenCodeTerminalUsageLimit } from './terminal-usage-limit-detect'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const NOW = Date.UTC(2026, 11, 12, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'
const PTY_ID = 'pty-opencode-1'

let root: string
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  root = mkdtempSync(join(tmpdir(), 'orca-opencode-terminal-limit-'))
  for (const id of [A, B]) {
    mkdirSync(join(root, 'opencode', id, 'data'), { recursive: true })
  }
  writeSecureFile(
    join(root, 'opencode', 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: A, label: 'Work', integrations: [], createdAt: 0 },
        { id: B, label: 'Personal', integrations: [], createdAt: 1 }
      ],
      activeAccountId: A
    })
  )
})
afterEach(() => {
  vi.useRealTimers()
  forgetManagedDataPaneProfile(PTY_ID)
  rmSync(root, { recursive: true, force: true })
})

/** The row Orca keeps for the Idle an OpenCode plugin posts after a failed root turn. */
function rowFromPlugin(fields: Record<string, unknown>): AgentStatusIpcPayload {
  const parsed = normalizeOpenCodeFamilyEvent(
    'opencode2',
    createHookListenerState(),
    'SessionIdle',
    '',
    PANE_KEY,
    { root_state: 'done', ...fields }
  )!
  return {
    ...parsed,
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: parsed.mainAgent!.stateStartedAt
  } as AgentStatusIpcPayload
}

async function runTurnEnd(row: AgentStatusIpcPayload, launchedOn: string | null | 'unknown') {
  if (launchedOn !== 'unknown') {
    noteManagedDataLaunchProfile(PTY_ID, { provider: 'opencode', accountId: launchedOn })
    commitManagedDataPaneProfile(PTY_ID, false)
  }
  const service = new ManagedDataAccountService(root)
  const select = vi.spyOn(service, 'select')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only these settings.
  let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only pane identity and liveness.
  const pty = { ptyId: PTY_ID, connectionId: null, connected: true } as RuntimePtyWorktreeRecord
  const terminal = createManagedDataAutomaticTerminalAdapter(
    'opencode',
    ['opencode', 'opencode2'],
    detectOpenCodeTerminalUsageLimit,
    {
      getPtyRecordForPaneKey: () => pty,
      paneOfPty: () => ({ paneKey: PANE_KEY }),
      getAgentStatusRowsForPane: () => [row],
      snapshotAgyHostPtys: () => [pty]
    },
    () => service
  )
  const adapter = createManagedDataSwitchAdapter('opencode', 'opencode', 'OpenCode', {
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
    hostLaunchHome: async () => ({
      kind: 'opencode',
      locator: { kind: 'managed', managedProfileId: A }
    }),
    readHookRow: () => row,
    phaseOf: () => 'done',
    readCooldowns: () => settings.accountCooldowns?.opencode,
    now: Date.now
  })
  const change: AgentPaneChange = {
    kind: 'moved',
    paneKey: PANE_KEY,
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    from: 'working',
    to: 'done',
    at: NOW,
    transition: 'errored'
  }
  trigger.observe(change)
  const outcome = await trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
  return {
    outcome,
    selects: select.mock.calls.length,
    active: service.list('opencode').activeAccountId,
    cooldownA: settings.accountCooldowns?.opencode?.[A],
    restarts: restart.mock.calls.length
  }
}

it.each([
  ['provider.rate-limit', {}, A, true],
  ['provider.quota', {}, A, true],
  ['provider.quota', { root_turn_error_status: 402 }, A, false],
  ['provider.transport', {}, A, false],
  ['MessageAbortedError', {}, A, false],
  ['provider.rate-limit', {}, 'unknown', false],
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
    }
  }
)
