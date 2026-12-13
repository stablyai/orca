// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { markLiveCodexSessionsForRestart } from '@/lib/agent-session/accounts/codex/codex-session-restart'
import { notifyWindowsCodexRestartKeptOldAccount } from '@/lib/agent-session/accounts/windows-codex-restart-refusal'
import * as processInspection from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import * as rendererPlatform from '@/app-shell/platform/renderer-app-platform'
import { verifyCodexBulkRestartConsentAtClaim } from './codex-bulk-restart-claim'
import { queueValidatedCodexBulkRestarts } from './codex-bulk-restart-execution'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeTab(id: string, worktreeId: string, ptyId: string) {
  return {
    id,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ptyId,
    launchAgent: 'codex' as const
  }
}

function makeLayout(leafId: string, ptyId: string) {
  return {
    root: { type: 'leaf' as const, leafId },
    ptyIdsByLeafId: { [leafId]: ptyId },
    titlesByLeafId: {},
    activeLeafId: leafId,
    expandedLeafId: null
  }
}

function makeDoneCodexStatus(
  tabId: string,
  leafId: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  const paneKey = makePaneKey(tabId, leafId)
  return {
    state: 'done',
    prompt: '',
    updatedAt: 1000,
    stateStartedAt: 900,
    turnEndedAt: 1000,
    agentType: 'codex',
    paneKey,
    tabId,
    stateHistory: [],
    providerSession: {
      key: 'session_id',
      id: `sess-${tabId}`,
      cwd: '/repo/wt-a'
    },
    ...overrides
  }
}

describe('codex bulk restart lifecycle, consent binding, and retargeting invariants', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/tmp'),
        activeCodexManagedAccountId: 'acct-b',
        activeCodexManagedAccountIdsByRuntime: { host: 'acct-b', wsl: { Ubuntu: 'acct-b' } }
      },
      repos: [
        {
          id: 'repo-1',
          name: 'repo-1',
          path: '/repo',
          worktreeBasePath: '/repo-wt',
          defaultBranch: 'main'
        } as never
      ],
      projects: [],
      worktreesByRepo: {
        'repo-1': [
          {
            id: 'wt-a',
            repoId: 'repo-1',
            path: '/repo/wt-a',
            branch: 'main',
            isBare: false,
            isMain: true
          } as never
        ]
      },
      tabsByWorktree: {
        'wt-a': [makeTab('tab-1', 'wt-a', 'pty-1'), makeTab('tab-2', 'wt-a', 'pty-2')]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-1'], 'tab-2': ['pty-2'] },
      terminalLayoutsByTabId: {
        'tab-1': makeLayout(LEAF_1, 'pty-1'),
        'tab-2': makeLayout(LEAF_2, 'pty-2')
      },
      codexRestartNoticeByPtyId: {
        'pty-1': {
          previousAccountLabel: 'Account A',
          nextAccountLabel: 'Account B',
          previousAccountId: 'acct-a',
          nextAccountId: 'acct-b',
          laneKey: 'host'
        },
        'pty-2': {
          previousAccountLabel: 'Account A',
          nextAccountLabel: 'Account B',
          previousAccountId: 'acct-a',
          nextAccountId: 'acct-b',
          laneKey: 'host'
        }
      },
      pendingPaneAccountRestarts: {},
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1)],
        [makePaneKey('tab-2', LEAF_2), makeDoneCodexStatus('tab-2', LEAF_2)]
      ]),
      lastTerminalInputAtByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {}
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('enforces D2-1 atomic cancelPendingCodexRestart and D2-4 restartConsent cleanup + re-queue preservation', () => {
    const toastInfo = vi.spyOn(toast, 'info').mockImplementation(() => 'toast-1')
    queueValidatedCodexBulkRestarts(useAppStore.getState(), {
      originPtyId: 'pty-1',
      runtimeLaneKey: 'local|host',
      destinationAccount: { id: 'acct-b', label: 'Account B' },
      survivors: [
        {
          ptyId: 'pty-1',
          worktreeId: 'wt-a',
          tabId: 'tab-1',
          leafId: LEAF_1,
          wasBusyOrUncertain: false,
          wasFresh: false
        },
        {
          ptyId: 'pty-2',
          worktreeId: 'wt-a',
          tabId: 'tab-2',
          leafId: LEAF_2,
          wasBusyOrUncertain: false,
          wasFresh: false
        }
      ]
    })

    // B1 truthful non-counting toast; P2 focusOnRestart only true for clicked originPtyId.
    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo.mock.calls[0]?.[0]).toBe('Restarting 2 Codex sessions on Account B.')
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.restartConsent?.focusOnRestart
    ).toBe(true)
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-2']?.restartConsent?.focusOnRestart
    ).toBe(false)

    // Detached->mounted re-queue without consent preserves existing restartConsent while restartRequested is true (D2-4).
    useAppStore.getState().queuePaneAccountRestarts(['pty-2'], 'codex')
    expect(useAppStore.getState().codexRestartNoticeByPtyId['pty-2']?.restartConsent).toBeDefined()

    // While pending, atomic cancel succeeds, drops pending entry, strips restartConsent, and dismisses (D2-1).
    expect(useAppStore.getState().cancelPendingCodexRestart('pty-2')).toBe(true)
    expect(useAppStore.getState().pendingPaneAccountRestarts['pty-2']).toBeUndefined()
    expect(useAppStore.getState().codexRestartNoticeByPtyId['pty-2']).toMatchObject({
      dismissed: true
    })
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-2']?.restartRequested
    ).toBeUndefined()
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-2']?.restartConsent
    ).toBeUndefined()

    // After claim consumes pending entry, cancel returns false and must NOT dismiss (D2-1).
    expect(useAppStore.getState().consumePendingPaneAccountRestart('pty-1')).toBe('codex')
    expect(useAppStore.getState().cancelPendingCodexRestart('pty-1')).toBe(false)
    expect(useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.restartRequested).toBe(true)
    expect(useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.dismissed).toBeUndefined()

    // Reopen strips both restartRequested and restartConsent so a later single-pane Restart has no stale consent (D2-4).
    useAppStore.getState().reopenCodexRestartPrompt('pty-1')
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.restartRequested
    ).toBeUndefined()
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.restartConsent
    ).toBeUndefined()
    useAppStore.getState().queuePaneAccountRestarts(['pty-1'], 'codex')
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.restartConsent
    ).toBeUndefined()
  })

  it('rejects claim on PTY rebind migration, active-account retargeting (including hosted WSL), or delayed busy/fresh escalation (D2-3, C1)', () => {
    queueValidatedCodexBulkRestarts(useAppStore.getState(), {
      originPtyId: 'pty-1',
      runtimeLaneKey: 'local|host',
      destinationAccount: { id: 'acct-b', label: 'Account B' },
      survivors: [
        {
          ptyId: 'pty-1',
          worktreeId: 'wt-a',
          tabId: 'tab-1',
          leafId: LEAF_1,
          wasBusyOrUncertain: false,
          wasFresh: false
        }
      ]
    })

    // Locally idle pane passes claim even without synchronous host attention (C1).
    expect(
      verifyCodexBulkRestartConsentAtClaim(useAppStore.getState(), {
        ptyId: 'pty-1',
        worktreeId: 'wt-a',
        tabId: 'tab-1',
        leafId: LEAF_1,
        startupCwd: null
      })
    ).toEqual({ allowed: true, focusOnRestart: true })

    // PTY migration onto a replacement PTY ID on the same leaf must fail claim (D2-3).
    useAppStore.setState((s) => ({
      codexRestartNoticeByPtyId: {
        'pty-replaced': s.codexRestartNoticeByPtyId['pty-1']
      },
      terminalLayoutsByTabId: { 'tab-1': makeLayout(LEAF_1, 'pty-replaced') }
    }))
    expect(
      verifyCodexBulkRestartConsentAtClaim(useAppStore.getState(), {
        ptyId: 'pty-replaced',
        worktreeId: 'wt-a',
        tabId: 'tab-1',
        leafId: LEAF_1,
        startupCwd: null
      }).allowed
    ).toBe(false)

    // Restore pty-1 and verify local busy escalation fails claim (D2-3).
    useAppStore.setState((s) => ({
      codexRestartNoticeByPtyId: {
        'pty-1': s.codexRestartNoticeByPtyId['pty-replaced']
      },
      terminalLayoutsByTabId: { 'tab-1': makeLayout(LEAF_1, 'pty-1') },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1, { state: 'working' })]
      ])
    }))
    expect(
      verifyCodexBulkRestartConsentAtClaim(useAppStore.getState(), {
        ptyId: 'pty-1',
        worktreeId: 'wt-a',
        tabId: 'tab-1',
        leafId: LEAF_1,
        startupCwd: null
      }).allowed
    ).toBe(false)

    // Fresh escalation when !wasFresh fails claim (D2-3).
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          makePaneKey('tab-1', LEAF_1),
          makeDoneCodexStatus('tab-1', LEAF_1, { providerSession: undefined })
        ]
      ])
    })
    expect(
      verifyCodexBulkRestartConsentAtClaim(useAppStore.getState(), {
        ptyId: 'pty-1',
        worktreeId: 'wt-a',
        tabId: 'tab-1',
        leafId: LEAF_1,
        startupCwd: null
      }).allowed
    ).toBe(false)

    // Hosted WSL settings mismatch fails claim (D2-4).
    const hostedPty = toRemoteRuntimePtyId('p1', 'env-wsl')
    useAppStore.setState({
      tabsByWorktree: { 'wt-a': [makeTab('tab-1', 'wt-a', hostedPty)] },
      ptyIdsByTabId: { 'tab-1': [hostedPty] },
      terminalLayoutsByTabId: { 'tab-1': makeLayout(LEAF_1, hostedPty) },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1)]
      ]),
      codexRestartNoticeByPtyId: {
        [hostedPty]: {
          previousAccountLabel: 'Account A',
          nextAccountLabel: 'Account B',
          previousAccountId: 'acct-a',
          nextAccountId: 'acct-b',
          laneKey: 'wsl:Ubuntu',
          restartRequested: true,
          restartConsent: {
            originalPtyId: hostedPty,
            nextAccountId: 'acct-b',
            nextAccountLabel: 'Account B',
            runtimeLaneKey: 'remote:env-wsl|wsl:Ubuntu',
            tabId: 'tab-1',
            leafId: LEAF_1,
            wasBusyOrUncertain: true,
            wasFresh: false,
            focusOnRestart: false
          }
        }
      },
      settings: {
        ...getDefaultSettings('/tmp'),
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'acct-c' } }
      }
    })
    expect(
      verifyCodexBulkRestartConsentAtClaim(useAppStore.getState(), {
        ptyId: hostedPty,
        worktreeId: 'wt-a',
        tabId: 'tab-1',
        leafId: LEAF_1,
        startupCwd: null
      }).allowed
    ).toBe(false)
  })

  it('invalidates A->B->C and A->B->A synchronously and blocks stale out-of-order B scan from overwriting C on env:<id> (C4, C5, D2-4)', async () => {
    const remotePty = toRemoteRuntimePtyId('p1', 'env-1')
    useAppStore.setState({
      tabsByWorktree: {
        'wt-a': [makeTab('tab-r1', 'wt-a', remotePty), makeTab('tab-host', 'wt-a', 'pty-1')]
      },
      ptyIdsByTabId: { 'tab-r1': [remotePty], 'tab-host': ['pty-1'] },
      terminalLayoutsByTabId: {
        'tab-r1': makeLayout(LEAF_1, remotePty),
        'tab-host': makeLayout(LEAF_2, 'pty-1')
      },
      codexRestartNoticeByPtyId: {
        [remotePty]: {
          previousAccountLabel: 'Account A',
          nextAccountLabel: 'Account B',
          previousAccountId: 'acct-a',
          nextAccountId: 'acct-b',
          laneKey: 'env:env-1',
          restartRequested: true,
          restartConsent: {
            originalPtyId: remotePty,
            nextAccountId: 'acct-b',
            nextAccountLabel: 'Account B',
            runtimeLaneKey: 'remote:env-1|env:env-1',
            tabId: 'tab-r1',
            leafId: LEAF_1,
            wasBusyOrUncertain: true,
            wasFresh: false,
            focusOnRestart: false
          }
        },
        'pty-1': {
          previousAccountLabel: 'Account A',
          nextAccountLabel: 'Account B',
          previousAccountId: 'acct-a',
          nextAccountId: 'acct-b',
          laneKey: 'host'
        }
      },
      pendingPaneAccountRestarts: { [remotePty]: 'codex' }
    })

    vi.stubGlobal('window', {
      api: {
        codexAccounts: {
          listRecordedPaneLanes: vi.fn(async () => ({})),
          listStalePanes: vi.fn(async () => [])
        }
      }
    })

    // Control inspection resolution order so pass B resolves AFTER pass C (C5).
    const resolvers: (() => void)[] = []
    vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(() =>
            resolve({
              foregroundProcess: 'codex',
              hasChildProcesses: true,
              source: 'runtime'
            } as never)
          )
        })
    )

    // Start pass B on env-1 (simulating an unawaited earlier switch).
    const passB = markLiveCodexSessionsForRestart({
      previousAccountLabel: 'Account A',
      nextAccountLabel: 'Account B',
      previousAccountId: 'acct-a',
      nextAccountId: 'acct-b',
      owner: { kind: 'environment', environmentId: 'env-1' }
    })

    // Start pass C on env-1: synchronously invalidates pending bulk consent for B and retargets to C!
    const passC = markLiveCodexSessionsForRestart({
      previousAccountLabel: 'Account B',
      nextAccountLabel: 'Account C',
      previousAccountId: 'acct-b',
      nextAccountId: 'acct-c',
      owner: { kind: 'environment', environmentId: 'env-1' }
    })

    expect(useAppStore.getState().pendingPaneAccountRestarts[remotePty]).toBeUndefined()
    expect(useAppStore.getState().codexRestartNoticeByPtyId[remotePty]).toMatchObject({
      previousAccountId: 'acct-a',
      nextAccountId: 'acct-c',
      nextAccountLabel: 'Account C',
      laneKey: 'env:env-1'
    })
    expect(
      useAppStore.getState().codexRestartNoticeByPtyId[remotePty]?.restartRequested
    ).toBeUndefined()

    // Flush pass C first, then pass B; stale pass B must NOT overwrite C!
    await vi.waitFor(() => expect(resolvers.length).toBe(2))
    resolvers[1]()
    await passC
    resolvers[0]()
    await passB

    expect(useAppStore.getState().codexRestartNoticeByPtyId[remotePty]).toMatchObject({
      previousAccountId: 'acct-a',
      nextAccountId: 'acct-c',
      nextAccountLabel: 'Account C',
      laneKey: 'env:env-1'
    })

    // Switching back to A (A->B->A) synchronously deletes notice and drops pending restart.
    useAppStore.getState().invalidateCodexNoticesForAccountChange({
      isLaneInScope: (lane) => lane === 'env:env-1',
      nextAccountId: 'acct-a',
      nextAccountLabel: 'Account A'
    })
    expect(useAppStore.getState().codexRestartNoticeByPtyId[remotePty]).toBeUndefined()
    // Independent host lane remains untouched.
    expect(useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.nextAccountId).toBe('acct-b')
  })

  it('calls listRecordedPaneLanes on Windows refusal only after listStalePanes confirms a stale pane (D2-5)', async () => {
    vi.spyOn(rendererPlatform, 'getRendererAppPlatform').mockReturnValue('win32')
    vi.spyOn(toast, 'error').mockImplementation(() => 'err-toast')

    const listStalePanes = vi.fn(async () => [])
    const listRecordedPaneLanes = vi.fn(async () => ({ 'pty-1': 'host' }))
    const list = vi.fn(async () => ({ accounts: [] }))

    vi.stubGlobal('window', {
      api: {
        codexAccounts: { listStalePanes, listRecordedPaneLanes, list }
      }
    })

    // Successful Windows replacement: zero extra listRecordedPaneLanes IPC calls.
    await expect(
      notifyWindowsCodexRestartKeptOldAccount('pty-1', 'codex', 'pty-old')
    ).resolves.toBe(false)
    expect(listStalePanes).toHaveBeenCalledTimes(1)
    expect(listRecordedPaneLanes).not.toHaveBeenCalled()

    // Confirmed stale pane on refusal: fetches recorded lane and restores notice with laneKey.
    listStalePanes.mockResolvedValueOnce([
      { ptyId: 'pty-1', launchAccountId: 'acct-a', activeAccountId: 'acct-b' }
    ] as never)
    useAppStore.setState({ codexRestartNoticeByPtyId: {} })
    await expect(
      notifyWindowsCodexRestartKeptOldAccount('pty-1', 'codex', 'pty-old')
    ).resolves.toBe(true)
    expect(listRecordedPaneLanes).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().codexRestartNoticeByPtyId['pty-1']?.laneKey).toBe('host')
  })

  it('emits truthful non-counting toast copy for mixed immediate + deferred remote and remote-only batches (B1)', () => {
    const toastInfo = vi.spyOn(toast, 'info').mockImplementation(() => 'toast-id')
    const remotePty = toRemoteRuntimePtyId('p1', 'env-1')
    useAppStore.setState({
      codexRestartNoticeByPtyId: {
        'pty-1': {
          previousAccountLabel: 'A',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        },
        [remotePty]: {
          previousAccountLabel: 'A',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'env:env-1'
        }
      }
    })

    queueValidatedCodexBulkRestarts(useAppStore.getState(), {
      originPtyId: 'pty-1',
      runtimeLaneKey: 'local|host',
      destinationAccount: { id: 'b', label: 'Work' },
      survivors: [
        {
          ptyId: 'pty-1',
          worktreeId: 'wt-a',
          tabId: 'tab-1',
          leafId: LEAF_1,
          wasBusyOrUncertain: false,
          wasFresh: false
        },
        {
          ptyId: remotePty,
          worktreeId: 'wt-a',
          tabId: 'tab-2',
          leafId: LEAF_2,
          wasBusyOrUncertain: true,
          wasFresh: false
        }
      ]
    })
    expect(toastInfo).toHaveBeenLastCalledWith('Restarting 2 Codex sessions on Work.', {
      description: '1 remote session will restart when opened.'
    })

    queueValidatedCodexBulkRestarts(useAppStore.getState(), {
      originPtyId: remotePty,
      runtimeLaneKey: 'remote:env-1|env:env-1',
      destinationAccount: { id: 'b', label: 'Work' },
      survivors: [
        {
          ptyId: remotePty,
          worktreeId: 'wt-a',
          tabId: 'tab-2',
          leafId: LEAF_2,
          wasBusyOrUncertain: true,
          wasFresh: false
        }
      ]
    })
    expect(toastInfo).toHaveBeenLastCalledWith(
      'Queued 1 remote Codex session to restart on Work when opened.'
    )
  })
})
