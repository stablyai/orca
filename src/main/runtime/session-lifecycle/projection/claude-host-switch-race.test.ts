import { expect, it } from 'vitest'
import type { ClaudeRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { makeManagedAccount, makePty } from './automatic-pane-move.test-fixture'
import { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'

type RacePolicy = 'restart' | 'keep' | 'ask'
const racePane = (
  ptyId: string,
  tab: number,
  leaf: string,
  sessionId: string,
  accountId?: string
): readonly [string, string, string, string?] => [
  ptyId,
  `tab-${tab}:11111111-1111-4111-8111-1111111111${leaf}`,
  sessionId,
  accountId
]

function claudeSwitchRaceFixture(options: {
  slowShell: boolean
  setting?: RacePolicy
  accounts?: readonly string[]
  panes?: readonly (readonly [string, string, string, string?])[]
  pauseFirstRead?: boolean
  onForegroundRead?: (ptyId: string, readIndex: number) => Promise<void> | void
}) {
  const { slowShell, pauseFirstRead, onForegroundRead } = options
  const accountIds = options.accounts ?? ['Z', 'A', 'B', 'C', 'D']
  const paneSpecs = options.panes ?? [racePane('p0', 1, '01', 's1')]
  let setting: RacePolicy = options.setting ?? 'restart'
  const managed = accountIds.map((id) =>
    makeManagedAccount(id, `${id}@example.test`, `/tmp/claude-${id}`)
  )
  let active = accountIds[0]!
  const state = (): ClaudeRateLimitAccountsState => ({
    accounts: managed.map(({ managedAuthPath: home, ...rest }) => ({ ...rest, home })),
    activeAccountId: active,
    activeAccountIdsByRuntime: { host: active, wsl: {} }
  })
  const ptys = new Map<string, RuntimePtyWorktreeRecord>()
  const paneKeys = new Map<string, string>()
  const sessions = new Map<string, { key: 'session_id'; id: string }>()
  const front = new Map<string, string>()
  for (const [ptyId, paneKey, sessionId] of paneSpecs) {
    ptys.set(ptyId, { ...makePty(ptyId), launchAgent: 'claude' })
    paneKeys.set(ptyId, paneKey)
    sessions.set(paneKey, { key: 'session_id', id: sessionId })
    front.set(ptyId, 'claude')
  }
  const launches: string[] = []
  const during: ((nextPtyId: string, sessionId: string) => void)[] = []
  let seq = 0
  let fgReads = 0
  let releaseFirstRead: (() => void) | undefined
  const moves = new ClaudeRunningPaneMoves(
    {
      ptys,
      paneKeyOf: (pty) => paneKeys.get(pty.ptyId) ?? null,
      statusRowsOf: () => [],
      savedSessionOf: (_pty, paneKey) => {
        const providerSession = sessions.get(paneKey)
        return (
          providerSession && {
            paneKey,
            tabId: paneKey.split(':')[0]!,
            worktreeId: 'wt-1',
            agent: 'claude',
            providerSession,
            prompt: '',
            state: 'done',
            capturedAt: 1,
            updatedAt: 1
          }
        )
      },
      isAgentTeamsLead: () => false,
      foregroundName: async (id) => front.get(id) ?? null,
      restartRead: 'retry',
      readForeground: async (id) => {
        const readIndex = ++fgReads
        if (pauseFirstRead && readIndex === 1) {
          await new Promise<void>((resolve) => (releaseFirstRead = resolve))
        }
        await onForegroundRead?.(id, readIndex)
        return front.get(id) === 'claude'
      }
    },
    {
      refusalBeforeStop: () => null,
      readUnsentText: async () => false,
      composerHoldsUnsentText: () => false,
      restart: async (id, nextSession, stillCurrent, beforeStop) => {
        const current = ptys.get(id)
        if (!current || (stillCurrent && !(await stillCurrent())) || !beforeStop?.(current)) {
          return { ok: false, reason: 'busy' }
        }
        ptys.set(id, { ...current, connected: false })
        const nextId = `p-next-${++seq}`
        const sessionId = nextSession.providerSession?.id ?? ''
        launches.push(`${active}/${sessionId}`)
        ptys.set(nextId, { ...makePty(nextId), launchAgent: 'claude' })
        paneKeys.set(nextId, paneKeys.get(id)!)
        front.set(nextId, slowShell ? 'bash' : 'claude')
        during.shift()?.(nextId, sessionId)
        return { ok: true, ptyId: nextId }
      }
    },
    {
      getSettings: () => ({
        ...getDefaultSettings('/tmp'),
        claudeManagedAccounts: managed,
        claudeAccountSwitchRunningSessions: setting
      }),
      getAccounts: state,
      tellWindowPaneHeld: () => {}
    }
  )
  for (const [ptyId, paneKey, , accountId] of paneSpecs) {
    moves.restartedPanes.set(ptyId, {
      session: sessions.get(paneKey)!,
      accountId: accountId ?? active
    })
  }
  const pick = (
    to: string,
    opts?: {
      runningSessions?: RacePolicy
      target?: { runtime: 'host' } | { runtime: 'wsl'; distro: string }
    }
  ) => {
    const target = opts?.target ?? { runtime: 'host' as const }
    const before = { state: state(), accountId: active }
    if (target.runtime === 'host') {
      active = to
    }
    return moves.move({
      target,
      before,
      after: { state: state(), accountId: target.runtime === 'host' ? to : active },
      runningSessions: opts && 'runningSessions' in opts ? opts.runningSessions : 'restart'
    })
  }
  const idle = async (ticks = 60) => {
    for (let i = 0; i < ticks; i += 1) {
      await new Promise<void>((r) => setImmediate(r))
    }
  }
  const setSetting = (next: RacePolicy) => {
    setting = next
  }
  const runWhilePlanning = async <T>(whilePaused: () => Promise<T>): Promise<T> => {
    const first = pick('A', { runningSessions: 'restart' })
    await idle(4)
    const pending = whilePaused()
    releaseFirstRead?.()
    const [, result] = await Promise.all([first, pending])
    await idle()
    return result
  }
  return { moves, setSetting, runWhilePlanning, during, launches, pick, idle }
}

it('stops retrying when Keep lands during a Claude host restart or final foreground read', async () => {
  for (const [setting, aPolicy, bPolicy] of [
    ['restart', 'restart', 'keep'],
    ['keep', 'restart', undefined]
  ] as const) {
    const race = claudeSwitchRaceFixture({ slowShell: false, setting })
    race.during.push(() => void race.pick('B', { runningSessions: bPolicy }))
    await race.pick('A', { runningSessions: aPolicy })
    await race.idle()
    expect(race.launches).toEqual(['A/s1'])
    expect(race.moves.restartedPanes.get('p-next-1')?.accountId).toBeUndefined()
  }
  const lateKeep = claudeSwitchRaceFixture({
    slowShell: false,
    onForegroundRead: (_id, readIndex) => {
      if (readIndex === 2) {
        void lateKeep.pick('B', { runningSessions: 'keep' })
      }
    }
  })
  await lateKeep.pick('A')
  await lateKeep.idle()
  expect(lateKeep.launches).toEqual([])
})

it('leaves waiting terminals and splits where they were after Keep', async () => {
  const queued = claudeSwitchRaceFixture({
    slowShell: false,
    panes: [
      racePane('p0', 1, '01', 's0'),
      racePane('p1', 2, '02', 's1'),
      racePane('p2', 1, '03', 's2')
    ]
  })
  queued.during.push(() => void queued.pick('B', { runningSessions: 'keep' }))
  await queued.pick('A')
  await queued.idle()
  expect(queued.launches).toEqual(['A/s0'])
  expect(queued.moves.listPanes().map((p) => p.pty.ptyId)).toEqual(['p1', 'p2', 'p-next-1'])

  const planning = claudeSwitchRaceFixture({ slowShell: false, pauseFirstRead: true })
  await planning.runWhilePlanning(() => planning.pick('B', { runningSessions: 'keep' }))
  expect(planning.launches).toEqual([])
})

it('ignores WSL and same-account switches when tracking the host Keep choice', async () => {
  const wsl = { runtime: 'wsl' as const, distro: 'Ubuntu' }
  for (const [firstPolicy, secondTo, secondOpts, expected] of [
    ['keep', 'C', { runningSessions: 'restart', target: wsl }, ['A/s1']],
    ['keep', 'B', { runningSessions: 'restart' }, ['A/s1']],
    ['restart', 'C', { runningSessions: 'keep', target: wsl }, ['A/s1', 'B/s1']],
    ['restart', 'B', { runningSessions: 'keep' }, ['A/s1', 'B/s1']]
  ] as const) {
    const race = claudeSwitchRaceFixture({ slowShell: false })
    race.during.push(() => {
      void race.pick('B', { runningSessions: firstPolicy })
      void race.pick(secondTo, secondOpts)
    })
    await race.pick('A')
    await race.idle()
    expect(race.launches).toEqual(expected)
  }
})

it('moves to a later Restart after an intervening Keep', async () => {
  const midRestart = claudeSwitchRaceFixture({ slowShell: false })
  midRestart.during.push(() => {
    void midRestart.pick('B', { runningSessions: 'keep' })
    void midRestart.pick('C', { runningSessions: 'restart' })
  })
  await midRestart.pick('A')
  await midRestart.idle()
  expect(midRestart.launches).toEqual(['A/s1', 'C/s1'])

  const planning = claudeSwitchRaceFixture({ slowShell: false, pauseFirstRead: true })
  await planning.runWhilePlanning(() =>
    Promise.all([
      planning.pick('B', { runningSessions: 'keep' }),
      planning.pick('C', { runningSessions: 'restart' })
    ])
  )
  expect(planning.launches).toEqual(['C/s1'])
})

it('keeps summary and launches in agreement when the host setting flips before planning', async () => {
  for (const [initial, flipped, expectedSummary, expectedLaunches] of [
    ['keep', 'restart', undefined, []],
    ['restart', 'keep', { restarting: 1, notMoved: 0 }, ['B/s0', 'B/s1']]
  ] as const) {
    const race = claudeSwitchRaceFixture({
      slowShell: false,
      setting: initial,
      pauseFirstRead: true,
      panes: [racePane('p0', 1, '01', 's0', 'Z'), racePane('p1', 2, '02', 's1', 'A')]
    })
    const secondSummary = await race.runWhilePlanning(() => {
      const second = race.pick('B', { runningSessions: undefined })
      race.setSetting(flipped)
      return second
    })
    expect(secondSummary).toEqual(expectedSummary)
    expect(race.launches).toEqual(expectedLaunches)
  }
})
