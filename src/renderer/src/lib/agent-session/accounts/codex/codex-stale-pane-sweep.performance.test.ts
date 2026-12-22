// @vitest-environment happy-dom
// Guards startup stale-Codex sweep: checks listStalePanes before inspecting terminal processes and caps scan concurrency at 8.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import * as processInspection from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  clientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../shared/testing/operation-count.test-support'
import {
  markLiveCodexSessionsForRestart,
  markRestoredStaleCodexSessionsForRestart
} from './codex-session-restart'
import { sweepRestoredCodexPanesForStaleAccounts } from './codex-stale-pane-sweep'

type StalePaneEntry = {
  ptyId: string
  launchAccountId: string | null
  activeAccountId: string | null
}

const SWEEP_STEPS_MS = [300, 1500, 4000, 10_000, 20_000, 30_000] as const

const CODEX_INSPECTION: TerminalProcessInspection = {
  foregroundProcess: 'codex',
  hasChildProcesses: true
}

const STUB_REPO = {
  id: 'repo-1',
  name: 'repo-1',
  path: '/repo',
  worktreeBasePath: '/repo-wt',
  defaultBranch: 'main'
}

const STUB_WORKTREE = {
  id: 'wt-a',
  repoId: 'repo-1',
  path: '/repo/wt-a',
  branch: 'main',
  isBare: false,
  isMain: true
}

const initialStoreState = useAppStore.getState()
let runCounter = 0

function staleEntry(ptyId: string): StalePaneEntry {
  return { ptyId, launchAccountId: 'acct-a', activeAccountId: 'acct-b' }
}

function seedTerminals(
  ptyIds: readonly string[],
  runtimeEnvironments?: { id: string; name: string }[]
) {
  const tabs = ptyIds.map((ptyId, index) => ({
    id: `tab-${runCounter}-${index}`,
    worktreeId: 'wt-a',
    title: `tab-${runCounter}-${index}`,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ptyId,
    launchAgent: 'codex' as const
  }))
  const ptyIdsByTabId = Object.fromEntries(tabs.map((tab, index) => [tab.id, [ptyIds[index]]]))
  useAppStore.setState({
    ...initialStoreState,
    settings: {
      ...getDefaultSettings('/tmp'),
      activeCodexManagedAccountId: 'acct-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acct-b', wsl: { Ubuntu: 'acct-b' } }
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only repo fields read by pane lane derivation.
    repos: [STUB_REPO as never],
    projects: [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only worktree fields read by pane lane derivation.
    worktreesByRepo: { 'repo-1': [STUB_WORKTREE as never] },
    ...(runtimeEnvironments
      ? {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only runtime environment fields read by lane resolution.
          runtimeEnvironments: runtimeEnvironments as never
        }
      : {}),
    tabsByWorktree: { 'wt-a': tabs },
    ptyIdsByTabId,
    terminalLayoutsByTabId: {},
    codexRestartNoticeByPtyId: {},
    pendingPaneAccountRestarts: {}
  })
}

function makeLocalPtyIds(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`)
}

async function drainSweep(): Promise<void> {
  for (const delayMs of SWEEP_STEPS_MS) {
    await vi.advanceTimersByTimeAsync(delayMs)
  }
}

function installCodexAccountsApi(args: {
  io?: ReturnType<typeof countIo>
  listStalePanes: (input: { ptyIds: string[] }) => Promise<StalePaneEntry[]>
  listRecordedPaneLanes?: (input: { ptyIds: string[] }) => Promise<Record<string, string>>
}) {
  const wrap = <T extends (...params: never[]) => unknown>(fn: T): T =>
    args.io ? args.io.wrap('rpc', fn) : fn
  const listStalePanes = vi.fn(wrap(args.listStalePanes))
  const listRecordedPaneLanes = vi.fn(
    wrap(
      args.listRecordedPaneLanes ??
        (async ({ ptyIds }): Promise<Record<string, string>> =>
          Object.fromEntries(ptyIds.map((id) => [id, 'host'])))
    )
  )
  const list = vi.fn(async () => ({
    accounts: [
      { id: 'acct-a', email: 'old@example.test' },
      { id: 'acct-b', email: 'new@example.test' }
    ]
  }))
  vi.stubGlobal('window', {
    api: { codexAccounts: { listStalePanes, listRecordedPaneLanes, list } }
  })
  return { listStalePanes, listRecordedPaneLanes, list }
}

function spyCodexInspections(
  resolveInspection: (ptyId: string) => Promise<TerminalProcessInspection>
): string[] {
  const inspectedPtyIds: string[] = []
  vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockImplementation((ptyId) => {
    inspectedPtyIds.push(ptyId)
    return resolveInspection(ptyId)
  })
  return inspectedPtyIds
}

describe('codex stale-pane startup sweep performance and correctness', () => {
  beforeEach(() => {
    runCounter += 1
    vi.useFakeTimers()
    vi.restoreAllMocks()
    useAppStore.setState(initialStoreState, true)
  })

  afterEach(async () => {
    // Let any active sweep complete its bounded 5-rung schedule so module state is clean for the next test.
    await drainSweep()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    useAppStore.setState(initialStoreState, true)
    vi.useRealTimers()
  })

  it('asks listStalePanes 5 times and runs 0 process inspections when no terminals are stale at 32 and 320 terminals', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          runCounter += 1
          const ptyIds = makeLocalPtyIds(size, `none-stale-${runCounter}`)
          seedTerminals(ptyIds)
          const api = installCodexAccountsApi({
            io,
            listStalePanes: async () => []
          })
          const inspectSpy = vi
            .spyOn(processInspection, 'inspectRuntimeTerminalProcess')
            .mockImplementation(
              io.wrap('rpc', async () => clientOnlyUnverifiableInspection('terminal_gone'))
            )
          return { ptyIds, api, inspectSpy }
        },
        async ({ ptyIds, api, inspectSpy }, size) => {
          sweepRestoredCodexPanesForStaleAccounts(useAppStore.getState())
          await drainSweep()
          expect(inspectSpy, `inspections at ${size}`).toHaveBeenCalledTimes(0)
          expect(api.listRecordedPaneLanes, `lane reads at ${size}`).toHaveBeenCalledTimes(0)
          expect(api.listStalePanes, `stale asks at ${size}`).toHaveBeenCalledTimes(5)
          expect(api.listStalePanes.mock.calls[0]?.[0].ptyIds).toHaveLength(ptyIds.length)
        },
        {
          n: 32,
          ceiling: { fs: 0, rpc: 5, sql: 0 },
          io,
          cleanup: ({ inspectSpy }) => {
            inspectSpy.mockRestore()
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  it('notifies a stale terminal ready only on the fifth try without inspecting non-stale siblings', async () => {
    const ptyIds = makeLocalPtyIds(32, `fifth-try-${runCounter}`)
    const stalePtyId = ptyIds[0]
    seedTerminals(ptyIds)

    installCodexAccountsApi({
      listStalePanes: async ({ ptyIds: queried }) =>
        queried.includes(stalePtyId) ? [staleEntry(stalePtyId)] : []
    })

    let staleInspectAttempts = 0
    const inspectedPtyIds = spyCodexInspections(async (ptyId) => {
      if (ptyId === stalePtyId) {
        staleInspectAttempts += 1
        return staleInspectAttempts === 5
          ? CODEX_INSPECTION
          : clientOnlyUnverifiableInspection('terminal_gone')
      }
      return clientOnlyUnverifiableInspection('terminal_gone')
    })

    sweepRestoredCodexPanesForStaleAccounts(useAppStore.getState())

    for (const delayMs of [300, 1500, 4000, 10_000]) {
      await vi.advanceTimersByTimeAsync(delayMs)
      expect(useAppStore.getState().codexRestartNoticeByPtyId[stalePtyId]).toBeUndefined()
    }

    await vi.advanceTimersByTimeAsync(20_000)
    expect(useAppStore.getState().codexRestartNoticeByPtyId[stalePtyId]).toMatchObject({
      previousAccountId: 'acct-a',
      nextAccountId: 'acct-b',
      laneKey: 'host'
    })
    expect(inspectedPtyIds).toEqual([stalePtyId, stalePtyId, stalePtyId, stalePtyId, stalePtyId])
  })

  it('catches an account switch at 0.5 s within the sweep without inspecting non-stale terminals before or after', async () => {
    const ptyIds = makeLocalPtyIds(32, `switch-away-${runCounter}`)
    const targetPtyId = ptyIds[0]
    seedTerminals(ptyIds)

    let switched = false
    installCodexAccountsApi({
      listStalePanes: async ({ ptyIds: queried }) =>
        switched && queried.includes(targetPtyId) ? [staleEntry(targetPtyId)] : []
    })
    const inspectedPtyIds = spyCodexInspections(async () => CODEX_INSPECTION)

    sweepRestoredCodexPanesForStaleAccounts(useAppStore.getState())

    // 0.3 s first attempt: nothing stale yet -> 0 inspections.
    await vi.advanceTimersByTimeAsync(300)
    expect(inspectedPtyIds).toEqual([])
    expect(useAppStore.getState().codexRestartNoticeByPtyId[targetPtyId]).toBeUndefined()

    // 0.5 s: user switches account.
    await vi.advanceTimersByTimeAsync(200)
    switched = true

    // Next rung fires at 0.3 s + 1.5 s = 1.8 s.
    await vi.advanceTimersByTimeAsync(1300)
    expect(useAppStore.getState().codexRestartNoticeByPtyId[targetPtyId]).toMatchObject({
      previousAccountId: 'acct-a',
      nextAccountId: 'acct-b',
      laneKey: 'host'
    })
    expect(inspectedPtyIds).toEqual([targetPtyId])
  })

  it('shows no notice when the account switches back during the scan and never inspects non-stale siblings', async () => {
    const ptyIds = makeLocalPtyIds(32, `switch-back-${runCounter}`)
    const stalePtyId = ptyIds[0]
    seedTerminals(ptyIds)

    let isStale = true
    const api = installCodexAccountsApi({
      listStalePanes: async ({ ptyIds: queried }) =>
        isStale && queried.includes(stalePtyId) ? [staleEntry(stalePtyId)] : []
    })

    let resolveInspection!: () => void
    const inspectedPtyIds = spyCodexInspections(
      () =>
        new Promise((resolve) => {
          resolveInspection = () => resolve(CODEX_INSPECTION)
        })
    )

    sweepRestoredCodexPanesForStaleAccounts(useAppStore.getState())
    await vi.advanceTimersByTimeAsync(300)
    expect(inspectedPtyIds).toEqual([stalePtyId])

    // Switch back to launch account while process inspection is in flight.
    isStale = false
    resolveInspection()
    await vi.advanceTimersByTimeAsync(0)

    expect(useAppStore.getState().codexRestartNoticeByPtyId[stalePtyId]).toBeUndefined()
    expect(api.listStalePanes).toHaveBeenCalledTimes(2)
  })

  it('runs at most 8 concurrent process inspections during both restored sweeps and live account switches', async () => {
    const ptyIds = makeLocalPtyIds(24, `concurrency-${runCounter}`)
    seedTerminals(ptyIds)

    installCodexAccountsApi({
      listStalePanes: async ({ ptyIds: queried }) => queried.map(staleEntry)
    })

    let inFlight = 0
    let peakInFlight = 0
    const pending: (() => void)[] = []
    vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockImplementation(
      () =>
        new Promise((resolve) => {
          inFlight += 1
          peakInFlight = Math.max(peakInFlight, inFlight)
          pending.push(() => {
            inFlight -= 1
            resolve(CODEX_INSPECTION)
          })
        })
    )

    const flushAllPending = async () => {
      while (pending.length > 0) {
        for (const release of pending.splice(0)) {
          release()
        }
        await vi.advanceTimersByTimeAsync(0)
      }
    }

    const sweepPromise = markRestoredStaleCodexSessionsForRestart({ ptyIds })
    await vi.advanceTimersByTimeAsync(0)
    expect(pending.length).toBe(8)
    expect(peakInFlight).toBe(8)
    await flushAllPending()
    await sweepPromise
    expect(peakInFlight).toBe(8)
    expect(Object.keys(useAppStore.getState().codexRestartNoticeByPtyId)).toHaveLength(24)

    // Live account switch also bounds concurrent inspections to 8.
    peakInFlight = 0
    const switchPromise = markLiveCodexSessionsForRestart({
      previousAccountLabel: 'Account A',
      nextAccountLabel: 'Account B',
      previousAccountId: 'acct-a',
      nextAccountId: 'acct-b',
      owner: { kind: 'local' }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(pending.length).toBe(8)
    expect(peakInFlight).toBe(8)
    await flushAllPending()
    await switchPromise
    expect(peakInFlight).toBe(8)
  })

  it('keeps WSL terminals notified on their WSL lane while excluding non-stale local and remote terminals', async () => {
    const wslStalePtyId = `wsl-stale-${runCounter}`
    const localFreshPtyId = `local-fresh-${runCounter}`
    const remotePtyId = toRemoteRuntimePtyId(`remote-${runCounter}`, 'env-1')
    const sshPtyId = `ssh:conn-1@@ssh-${runCounter}`
    seedTerminals(
      [wslStalePtyId, localFreshPtyId, remotePtyId, sshPtyId],
      [{ id: 'env-1', name: 'Remote Host' }]
    )

    const api = installCodexAccountsApi({
      listStalePanes: async ({ ptyIds: queried }) =>
        queried.includes(wslStalePtyId) ? [staleEntry(wslStalePtyId)] : [],
      listRecordedPaneLanes: async ({ ptyIds: queried }) =>
        Object.fromEntries(queried.map((id) => [id, id === wslStalePtyId ? 'wsl:Ubuntu' : 'host']))
    })
    const inspectedPtyIds = spyCodexInspections(async () => CODEX_INSPECTION)

    await markRestoredStaleCodexSessionsForRestart()

    expect(api.listStalePanes.mock.calls[0]?.[0].ptyIds).toEqual([wslStalePtyId, localFreshPtyId])
    expect(inspectedPtyIds).toEqual([wslStalePtyId])
    expect(useAppStore.getState().codexRestartNoticeByPtyId).toEqual({
      [wslStalePtyId]: expect.objectContaining({
        previousAccountId: 'acct-a',
        nextAccountId: 'acct-b',
        laneKey: 'wsl:Ubuntu'
      })
    })
  })
})
