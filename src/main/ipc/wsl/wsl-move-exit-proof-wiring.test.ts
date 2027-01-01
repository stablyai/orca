import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { Store } from '../../persistence/loading-store/store'

const app = vi.hoisted(() => {
  const state: {
    daemon: object[] | null
    hasDaemon: boolean
    inProcess: object[]
    other: string | null
    historyDir: string
  } = {
    other: null,
    daemon: [],
    hasDaemon: true,
    inProcess: [],
    historyDir: ''
  }
  return state
})
vi.mock('../../daemon/launch/daemon-launch-paths', () => ({
  getDaemonHistoryDirPath: () => app.historyDir
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => (app.hasDaemon ? {} : null),
  isDeferredDaemonInitPending: () => !app.hasDaemon,
  ensureDaemonPtyProviderInitialized: async () => {
    throw new Error('the daemon did not start')
  },
  listLiveDaemonSessions: async () => app.daemon,
  listInProcessFallbackTerminals: async () => app.inProcess,
  listInProcessTerminals: async () => app.inProcess
}))
vi.mock('../../daemon/providers/lifecycle/unlisted-live-daemon', () => ({
  findUnlistedLiveDaemon: async () => app.other
}))
const { listWslMoveLiveSessions, proveWslMoveExitedInApp, wslMoveTerminalName } =
  await import('./wsl-move-exit-proof-wiring')

const FLOATING = 'global-floating-terminal@@a1'
const INSIDE = 'W:\\me\\app\\src'
const OUTSIDE = 'C:\\Users\\me'
const OTHER_PROJECT = 'repo-2::C:\\code\\other'

beforeEach(() => {
  Object.assign(app, {
    daemon: [],
    hasDaemon: true,
    inProcess: [],
    other: null,
    historyDir: mkdtempSync(join(tmpdir(), 'wsl-move-exit-proof-'))
  })
})
afterEach(() => rmSync(app.historyDir, { recursive: true, force: true }))

function save(
  sessionId: string,
  started: string,
  checkpointed?: string | null,
  probed?: string
): void {
  const dir = join(app.historyDir, encodeURIComponent(sessionId))
  mkdirSync(dir)
  const size = { cols: 80, rows: 24 }
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify({
      cwd: started,
      lastProbedCwd: probed,
      ...size,
      startedAt: 'x',
      endedAt: null,
      exitCode: null
    })
  )
  if (checkpointed === undefined) {
    return
  }
  const checkpoint = {
    snapshotAnsi: '',
    scrollbackAnsi: '',
    rehydrateSequences: '',
    cwd: checkpointed,
    ...size,
    modes: {
      bracketedPaste: false,
      mouseTracking: false,
      applicationCursor: false,
      alternateScreen: false
    },
    scrollbackLines: 0,
    checkpointedAt: 'x'
  }
  // A null folder here stands for a checkpoint that was cut short.
  writeFileSync(
    join(dir, 'checkpoint.json'),
    checkpointed === null ? '{' : JSON.stringify(checkpoint)
  )
}

function prove(keys: string[] = [], isScopeFenced = () => true) {
  const tab = { id: 'tab-1', ptyId: `local|${FLOATING}`, title: 'cmd.exe', customTitle: 'Notes' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proof reads only the tabs.
  const store = {
    getWorkspaceSession: () => ({
      tabsByWorktree: { 'global-floating-terminal': [tab] },
      terminalLayoutsByTabId: {}
    }),
    getFolderWorkspaces: () => [
      { id: 'f1', folderPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes' }
    ]
  } as unknown as Store
  const scope = {
    distro: 'Ubuntu',
    mappedDrives: [{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu\\home' }],
    workspaceKeys: new Set([
      'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
      'folder:f1',
      ...keys
    ]),
    sessionIds: new Set<string>()
  }
  return proveWslMoveExitedInApp(
    store,
    scope,
    (sessionId) => wslMoveTerminalName(store.getWorkspaceSession(), sessionId, () => 'Side window'),
    isScopeFenced
  )
}

const silentShell = { sessionId: FLOATING, isAlive: true, cwd: null }

it.each([
  ['started and was last saved outside', OUTSIDE, OUTSIDE, { verdict: 'exited' }],
  [
    'started inside',
    INSIDE,
    OUTSIDE,
    { verdict: 'live', terminalNames: ['Notes (Side window)'], liveTerminal: 'floating' }
  ],
  [
    'was last saved inside',
    OUTSIDE,
    INSIDE,
    { verdict: 'live', terminalNames: ['Notes (Side window)'] }
  ],
  [
    'has a saved folder that cannot be read',
    OUTSIDE,
    null,
    { verdict: 'unverifiable', pauseReason: 'exit_unknown_terminal' }
  ]
])('judges a shell that never reports its folder and %s', async (_, started, saved, proof) => {
  app.daemon = [silentShell]
  save(FLOATING, started, saved)
  await expect(prove()).resolves.toMatchObject(proof)
})

it("lets another project's silent shell stay in a moved project, but not one that reports it", async () => {
  const sessionId = `repo-2::${INSIDE}@@b2`
  app.daemon = [{ sessionId, isAlive: true, cwd: null }]
  save(sessionId, INSIDE)
  await expect(prove()).resolves.toEqual({ verdict: 'exited' })
  app.daemon = [{ sessionId, isAlive: true, cwd: INSIDE }]
  await expect(prove()).resolves.toMatchObject({ verdict: 'live', liveTerminal: 'other_project' })
})

it('proves nothing when new terminals were allowed again during the listing', async () => {
  const isScopeFenced = vi.fn(() => false).mockReturnValueOnce(true)
  await expect(prove([], isScopeFenced)).resolves.toMatchObject({ verdict: 'unverifiable' })
})

it.each([
  [{ cwd: OUTSIDE }, { verdict: 'exited' }],
  [{ cwd: '', worktreeId: OTHER_PROJECT }, { verdict: 'exited' }],
  [
    { cwd: INSIDE, worktreeId: OTHER_PROJECT },
    { verdict: 'live', sessionIds: ['7'] }
  ],
  [
    { cwd: '', worktreeId: 'global-floating-terminal' },
    { verdict: 'unverifiable', pauseReason: 'exit_outside_daemon' }
  ]
])('judges in-process terminal %o by project and folder', async (terminal, proof) => {
  app.inProcess = [{ id: '7', ...terminal }]
  await expect(prove()).resolves.toMatchObject(proof)
})

it('never takes a daemon that did not answer for closed terminals', async () => {
  app.daemon = null
  await expect(prove()).resolves.toMatchObject({
    verdict: 'unverifiable',
    pauseReason: 'exit_daemon_silent'
  })
})

it('refuses while a daemon the listing leaves out is running', async () => {
  app.other = 'newer'
  await expect(prove()).resolves.toMatchObject({
    verdict: 'unverifiable',
    pauseReason: 'exit_other_daemon',
    otherDaemon: 'newer'
  })
})

it('lists the running terminals a pause of the workspace could end', async () => {
  const moved = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
  const alias = 'repo-1::\\\\wsl$\\ubuntu\\home\\me\\app'
  const leaf = '0b9f6c0e-52a1-4a5e-9d3e-6a1f0c2d7e11'
  const tab = {
    id: 'tab-1',
    ptyId: null,
    worktreeId: moved,
    title: 'bash',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  const session = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [moved]: [tab] },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: null,
        activeLeafId: leaf,
        expandedLeafId: null,
        ptyIdsByLeafId: { [leaf]: `local|${OTHER_PROJECT}@@shown` }
      }
    }
  }
  const scope = { workspaceIds: [moved], workspaceKeys: new Set([moved]) }
  app.daemon = [
    { sessionId: `${alias}@@own`, isAlive: true },
    { sessionId: `${moved}@@ended`, isAlive: false },
    { sessionId: `${OTHER_PROJECT}@@shown`, isAlive: true },
    { sessionId: `${OTHER_PROJECT}@@other`, isAlive: true }
  ]
  app.inProcess = [{ id: '7', cwd: '', worktreeId: moved }]
  await expect(listWslMoveLiveSessions(session, scope, 'pause-only')).resolves.toEqual([
    `${alias}@@own`,
    `${OTHER_PROJECT}@@shown`,
    '7'
  ])
  app.daemon = null
  await expect(listWslMoveLiveSessions(session, scope, 'pause-only')).resolves.toBeNull()

  app.hasDaemon = false
  await expect(listWslMoveLiveSessions(session, scope, 'pause-only')).resolves.toEqual(['7'])
  await expect(listWslMoveLiveSessions(session, scope, 'move')).resolves.toBeNull()
})
