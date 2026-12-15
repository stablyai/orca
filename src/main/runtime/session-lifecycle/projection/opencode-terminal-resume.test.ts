import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  commitManagedDataPaneProfile,
  forgetManagedDataPaneProfile,
  noteManagedDataLaunchProfile
} from '../../../managed-data-accounts/managed-data-pane-profiles'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID,
  managedDataPaneRestartEnv
} from '../../../../shared/agent-launch/environment/managed-data-account-resume'
import {
  createManagedDataAutomaticTerminalAdapter,
  subscribeOpenCodeTerminalAvailability
} from './managed-data-automatic-terminal-adapter'
import { AutomaticPaneMover } from './automatic-pane-move'
import { createManagedDataSwitchAdapter } from '../../../managed-data-accounts/automatic-managed-data-account-switch'
import { sharedOpenCodeSwitchResult } from '../../../managed-data-accounts/profile-sign-in-marks'
import { TerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit'
import { detectOpenCodeTerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit-detect'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ManagedDataAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-switch-adapter'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const ptys: string[] = []

function makePty(ptyId: string): RuntimePtyWorktreeRecord {
  ptys.push(ptyId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal local live PTY fixture.
  return { ptyId, connected: true, connectionId: null, isWsl: false, wslDistro: null } as never
}

function makeRow(agentType: 'opencode' | 'opencode2', sessionId?: string): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook row fixture.
  return {
    agentType,
    structuredHost: false,
    ...(sessionId ? { providerSession: { key: 'session_id', id: sessionId } } : {})
  } as never
}

afterEach(() => {
  while (ptys.length > 0) {
    forgetManagedDataPaneProfile(ptys.pop()!)
  }
})

describe('OpenCode shared terminal and worker resume', () => {
  it('enables resumes for shared OpenCode panes (both aliases), blocks legacy/missing-session panes before stop, and overrides old resume pins', async () => {
    const pShared = makePty('pty-shared')
    const pAlias = makePty('pty-alias')
    const pLegacy = makePty('pty-legacy')
    const pNoSession = makePty('pty-nosess')

    noteManagedDataLaunchProfile('pty-shared', { provider: 'opencode', accountId: A, shared: true })
    commitManagedDataPaneProfile('pty-shared', false)
    noteManagedDataLaunchProfile('pty-alias', { provider: 'opencode', accountId: A, shared: true })
    commitManagedDataPaneProfile('pty-alias', false)
    noteManagedDataLaunchProfile('pty-legacy', { provider: 'opencode', accountId: A })
    commitManagedDataPaneProfile('pty-legacy', false)
    noteManagedDataLaunchProfile('pty-nosess', { provider: 'opencode', accountId: A, shared: true })
    commitManagedDataPaneProfile('pty-nosess', false)

    const C = '33333333-3333-4333-8333-333333333333'
    let activeId: string | null = B
    let foreground: string | null = 'opencode'
    let hasController = true
    let onChanged = (): void => {}
    const state = (): ManagedDataAccountsState => ({
      activeAccountId: activeId,
      accounts: [
        { id: A, label: 'A', integrations: ['openai'], credentialIds: ['c-a'], createdAt: 1 },
        { id: B, label: 'B', integrations: ['openai'], credentialIds: ['c-b'], createdAt: 2 },
        { id: C, label: 'C-legacy', integrations: ['openai'], createdAt: 3 }
      ]
    })
    const rowsByPane = new Map<string, AgentStatusIpcPayload[]>([
      ['t1:shared', [makeRow('opencode', 'ses_shared_1')]],
      ['t1:alias', [makeRow('opencode2', 'ses_alias_2')]],
      ['t1:legacy', [makeRow('opencode', 'ses_legacy_3')]],
      ['t1:nosess', [makeRow('opencode')]]
    ])
    const ptyByPane = new Map<string, RuntimePtyWorktreeRecord>([
      ['t1:shared', pShared],
      ['t1:alias', pAlias],
      ['t1:legacy', pLegacy],
      ['t1:nosess', pNoSession]
    ])
    const paneByPty = new Map<string, string>([
      ['pty-shared', 't1:shared'],
      ['pty-alias', 't1:alias'],
      ['pty-legacy', 't1:legacy'],
      ['pty-nosess', 't1:nosess']
    ])

    const adapter = createManagedDataAutomaticTerminalAdapter(
      'opencode',
      ['opencode', 'opencode2'],
      () => null,
      {
        getPtyRecordForPaneKey: (k) => ptyByPane.get(k),
        paneOfPty: (p) => ({ paneKey: p ? (paneByPty.get(p.ptyId) ?? null) : null }),
        getAgentStatusRowsForPane: (k) => rowsByPane.get(k) ?? [],
        snapshotAgyHostPtys: () => [pShared, pAlias, pLegacy, pNoSession],
        ptyController: () =>
          hasController
            ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal foreground probe fixture.
              ({ getForegroundProcess: async () => foreground } as never)
            : null
      },
      () => ({
        list: state,
        snapshot: state,
        onChanged: (listener) => {
          onChanged = listener
          return () => {}
        }
      })
    )

    expect(adapter.resumes).toBe(true)
    expect(adapter.staysOnLaunchProfile).toBeUndefined()
    expect(adapter.isAccountSpent?.(A, { [A]: 5000 }, 1000)).toBe(true)
    expect(adapter.isAccountSpent?.(B, { [A]: 5000 }, 1000)).toBe(false)

    expect(adapter.paneForKey?.('t1:shared')?.cannotFollow).toBeUndefined()
    expect(adapter.paneForKey?.('t1:alias')?.cannotFollow).toBeUndefined()
    expect(adapter.paneForKey?.('t1:legacy')?.cannotFollow).toBe(true)
    expect(adapter.paneForKey?.('t1:nosess')?.cannotFollow).toBe(true)

    // Old UUID pin is overridden with shared store only when useSelectedAccount is true for OpenCode.
    expect(
      managedDataPaneRestartEnv('opencode2', true, { [MANAGED_DATA_ACCOUNT_RESUME_ENV]: A })
    ).toEqual({ [MANAGED_DATA_ACCOUNT_RESUME_ENV]: SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID })
    expect(
      managedDataPaneRestartEnv('opencode', false, { [MANAGED_DATA_ACCOUNT_RESUME_ENV]: A })
    ).toEqual({ [MANAGED_DATA_ACCOUNT_RESUME_ENV]: A })

    // AutomaticPaneMover moves the shared pane with useSelectedAccount: true and refuses legacy/nosess/invalid-target before stop.
    const stopped: string[] = []
    const restart = vi.fn(
      async (ptyId: string, _s: unknown, beforeStop?: () => boolean | Promise<boolean>) => {
        if (beforeStop && !(await beforeStop())) {
          return { ok: false as const, reason: 'busy' as const }
        }
        stopped.push(ptyId)
        return { ok: true as const, ptyId: 'pty-new' }
      }
    )
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'rest',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: restart
    })

    expect(await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:legacy')!)).toBe(false)
    expect(await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:nosess')!)).toBe(false)
    // Refuses before stop when destination is System (null), legacy profile, or pane exited to shell.
    activeId = null
    onChanged()
    expect(await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:alias')!)).toBe(false)
    activeId = C
    onChanged()
    expect(await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:alias')!)).toBe(false)
    activeId = B
    onChanged()
    foreground = 'bash'
    expect(await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:alias')!)).toBe(false)
    foreground = 'opencode2'
    hasController = false
    expect(await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:alias')!)).toBe(false)
    expect(stopped).toEqual([])

    hasController = true
    expect(
      await mover.movePane('opencode', adapter, adapter.paneForKey!('t1:alias')!, {
        continueAfterLimit: true
      })
    ).toBe(true)
    expect(stopped).toEqual(['pty-alias'])
    expect(restart).toHaveBeenCalledWith(
      'pty-alias',
      expect.objectContaining({
        agent: 'opencode2',
        providerSession: expect.objectContaining({ id: 'ses_alias_2' }),
        useSelectedAccount: true
      }),
      expect.any(Function),
      expect.any(Function)
    )

    // Switch result moves resumable shared terminal cuts and leaves legacy cuts on stays-on-profile.
    const sharedTermCut: AutomaticAccountSwitchCut = {
      id: 't1:shared',
      home: { kind: 'opencode', locator: { kind: 'shared' } },
      launchedAccountId: A,
      subject: {
        kind: 'terminal',
        paneKey: 't1:shared',
        ptyId: 'pty-shared',
        resumes: true,
        model: 'openai/gpt-5'
      },
      cut: { fence: 1, chain: 0, turnItemId: 'u1', turnEndedAt: 100, resetsAt: 5000 }
    }
    const legacyTermCut: AutomaticAccountSwitchCut = {
      id: 't1:legacy',
      home: { kind: 'opencode', locator: { kind: 'managed', managedProfileId: A } },
      launchedAccountId: A,
      subject: {
        kind: 'terminal',
        paneKey: 't1:legacy',
        ptyId: 'pty-legacy',
        resumes: false,
        model: 'openai/gpt-5'
      },
      cut: { fence: 1, chain: 0, turnItemId: 'u2', turnEndedAt: 100, resetsAt: 5000 }
    }
    const res = sharedOpenCodeSwitchResult(
      'opencode',
      [sharedTermCut, legacyTermCut],
      { id: B, label: 'B', integrations: ['openai'], credentialIds: ['c-b'], createdAt: 2 },
      'A',
      true,
      (list, to) =>
        list.map((cut) => ({ cut, reason: 'stays-on-profile', profiles: { from: 'A', to } }))
    )
    expect(res && 'handled' in res ? res.handled?.map((c) => c.id) : undefined).toEqual([
      't1:shared'
    ])
    expect(
      res && 'skippedReasons' in res ? res.skippedReasons?.map((r) => r.cut.id) : undefined
    ).toEqual(['t1:legacy'])
  })

  it('charges a shared OpenCode terminal/worker failure to the active login at failure time (A launch -> B active -> fails -> B marked, moves to C once, resumes on C)', async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    const NOW = 1_800_000_000_000
    let now = NOW
    let activeId: string | null = A
    const listeners = new Set<() => void>()
    const selectCalls: (string | null)[] = []
    const accounts = [
      { id: A, label: 'A', integrations: ['openai'], credentialIds: ['c-a'], createdAt: 1 },
      { id: B, label: 'B', integrations: ['openai'], credentialIds: ['c-b'], createdAt: 2 },
      { id: C, label: 'C', integrations: ['openai'], credentialIds: ['c-c'], createdAt: 3 }
    ]
    const state = (): ManagedDataAccountsState => ({ activeAccountId: activeId, accounts })
    const service = {
      list: state,
      snapshot: state,
      environmentForAccount: () => ({}),
      onChanged: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      select: async (
        _provider: string,
        nextId: string | null,
        guard?: (current: string | null) => boolean
      ) => {
        if (guard && !guard(activeId)) {
          return state()
        }
        selectCalls.push(nextId)
        activeId = nextId
        for (const l of listeners) {
          l()
        }
        return state()
      }
    }

    const pty = makePty('pty-abc')
    noteManagedDataLaunchProfile('pty-abc', { provider: 'opencode', accountId: A, shared: true })
    commitManagedDataPaneProfile('pty-abc', false)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook row fixture with typed OpenCode limit.
    const row = {
      agentType: 'opencode2',
      state: 'done',
      paneKey: 't1:abc',
      connectionId: null,
      structuredHost: false,
      receivedAt: NOW + 5_000,
      stateStartedAt: NOW + 4_500,
      providerSession: { key: 'session_id', id: 'ses_abc_1' },
      mainAgent: {
        state: 'done',
        stateStartedAt: NOW + 4_500,
        outcome: 'failure',
        failure: {
          error: 'provider_rate_limit',
          resetsAt: NOW + 3_600_000,
          model: 'openai/gpt-5'
        }
      }
    } as unknown as AgentStatusIpcPayload

    const terminal = createManagedDataAutomaticTerminalAdapter(
      'opencode',
      ['opencode', 'opencode2'],
      detectOpenCodeTerminalUsageLimit,
      {
        getPtyRecordForPaneKey: (k) => (k === 't1:abc' ? pty : undefined),
        paneOfPty: (p) => ({ paneKey: p?.ptyId === 'pty-abc' ? 't1:abc' : null }),
        getAgentStatusRowsForPane: (k) => (k === 't1:abc' ? [row] : []),
        snapshotAgyHostPtys: () => [pty],
        ptyController: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal foreground probe fixture.
          ({ getForegroundProcess: async () => 'opencode2' }) as never
      },
      () => service,
      () => now
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal settings fixture.
    let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
    const switchAdapter = createManagedDataSwitchAdapter('opencode', 'OpenCode', {
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      service: () => service,
      stateKey: (t, extra) => `${t}${extra}`,
      now: () => now,
      terminal
    })

    // Host switches A -> B at NOW while the pane (launched on A) stays alive.
    switchAdapter.stateKey(NOW)
    await service.select('opencode', B)
    selectCalls.length = 0

    // Even on the first terminal.paneAccount call after A->B, a turn predating the switch resolves to A,
    // while a turn after the switch resolves to B via the shared per-service timeline.
    const preSwitchRow = {
      ...row,
      stateStartedAt: NOW - 500,
      mainAgent: { ...row.mainAgent!, stateStartedAt: NOW - 500 }
    }
    let activeRow: AgentStatusIpcPayload = preSwitchRow
    const terminalWithSwitch = createManagedDataAutomaticTerminalAdapter(
      'opencode',
      ['opencode', 'opencode2'],
      detectOpenCodeTerminalUsageLimit,
      {
        getPtyRecordForPaneKey: (k) => (k === 't1:abc' ? pty : undefined),
        paneOfPty: (p) => ({ paneKey: p?.ptyId === 'pty-abc' ? 't1:abc' : null }),
        getAgentStatusRowsForPane: (k) => (k === 't1:abc' ? [activeRow] : []),
        snapshotAgyHostPtys: () => [pty]
      },
      () => service,
      () => now
    )
    expect(terminalWithSwitch.paneAccount(terminalWithSwitch.paneForKey!('t1:abc')!)).toBe(A)
    activeRow = row
    expect(terminalWithSwitch.paneAccount(terminalWithSwitch.paneForKey!('t1:abc')!)).toBe(B)

    const restarted: { ptyId: string; sessionId?: string; useSelectedAccount?: boolean }[] = []
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, spec, beforeStop) => {
        if (beforeStop && !(await beforeStop())) {
          return { ok: false as const, reason: 'busy' as const }
        }
        restarted.push({
          ptyId,
          sessionId: spec.providerSession?.id,
          useSelectedAccount: spec.useSelectedAccount
        })
        return { ok: true as const, ptyId: 'pty-abc-on-c' }
      }
    })

    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => new Map([['opencode', switchAdapter]]),
      paneMover: () => mover,
      hostLaunchHome: async () => ({ kind: 'opencode', locator: { kind: 'shared' } }),
      readHookRow: () => row,
      phaseOf: () => 'done',
      readCooldowns: () => settings.accountCooldowns?.opencode,
      now: () => now
    })

    // Pane fails while B is active in the shared store.
    now = NOW + 5_000
    trigger.observe({
      kind: 'moved',
      paneKey: 't1:abc',
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      from: 'working',
      to: 'done',
      at: now,
      transition: 'turn-finished'
    })
    const outcome = await trigger.awaitLimitSwitch('t1:abc', row.stateStartedAt)

    expect(outcome?.outcome).toBe('moved')
    expect(selectCalls).toEqual([C])
    expect(activeId).toBe(C)
    expect(settings.accountCooldowns?.opencode?.[B]).toBe(NOW + 3_600_000)
    expect(settings.accountCooldowns?.opencode?.[A]).toBeUndefined()
    expect(restarted).toEqual([
      { ptyId: 'pty-abc', sessionId: 'ses_abc_1', useSelectedAccount: true }
    ])
  })

  it('exposes live ptyIds/sessionRowPaneKeys guards and wakes waiting OpenCode terminals on account changes', () => {
    const pLocal = makePty('pty-oc-local')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal disconnected/remote PTY fixtures.
    const pDisconnected = { ptyId: 'pty-dead', connected: false, connectionId: null } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal remote PTY fixture.
    const pRemote = { ptyId: 'remote:1:pty-r', connected: true, connectionId: null } as never
    const ptysById = new Map<string, RuntimePtyWorktreeRecord>([
      ['pty-oc-local', pLocal],
      ['pty-dead', pDisconnected],
      ['remote:1:pty-r', pRemote]
    ])
    const rows: AgentStatusIpcPayload[] = [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal status row fixtures.
      {
        agentType: 'opencode',
        paneKey: 't1:p1',
        providerSession: { key: 'session_id', id: 'ses_1' }
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal status row fixtures.
      {
        agentType: 'opencode2',
        paneKey: 't2:p2',
        providerSession: { key: 'session_id', id: 'ses_1' }
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal status row fixtures.
      {
        agentType: 'opencode',
        paneKey: 't3:chat',
        structuredHost: true,
        providerSession: { key: 'session_id', id: 'ses_1' }
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal status row fixtures.
      {
        agentType: 'claude',
        paneKey: 't4:c1',
        providerSession: { key: 'session_id', id: 'ses_1' }
      } as never
    ]
    const adapter = createManagedDataAutomaticTerminalAdapter(
      'opencode',
      ['opencode', 'opencode2'],
      () => null,
      {
        ptysById,
        paneOfPty: () => ({ paneKey: null }),
        getAgentStatusRowsForPane: () => [],
        getAgentStatusRowsForSessionId: (id) => (id === 'ses_1' ? rows : []),
        snapshotAgyHostPtys: () => [pLocal]
      },
      () => ({ list: () => ({ accounts: [], activeAccountId: null }), onChanged: () => () => {} })
    )

    expect([...adapter.ptyIds!()]).toEqual(['pty-oc-local'])
    expect([...adapter.sessionRowPaneKeys!('ses_1')]).toEqual(['t1:p1', 't2:p2'])

    let listener: (() => void) | undefined
    const notified: (readonly ['opencode'])[] = []
    const dispose = subscribeOpenCodeTerminalAvailability(
      (providers) => notified.push(providers),
      () => ({
        onChanged: (fn) => {
          listener = fn
          return () => {
            listener = undefined
          }
        }
      })
    )
    listener?.()
    expect(notified).toEqual([['opencode']])
    dispose()
    expect(listener).toBeUndefined()
  })
})
