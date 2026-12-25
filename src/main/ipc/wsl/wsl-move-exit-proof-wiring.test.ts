import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'

const app = vi.hoisted(() => {
  const state: {
    daemon: object[] | null
    inProcess: object[]
    other: string | null
    historyDir: string
  } = {
    other: null,
    daemon: [],
    inProcess: [],
    historyDir: ''
  }
  return state
})
vi.mock('../../daemon/launch/daemon-launch-paths', () => ({
  getDaemonHistoryDirPath: () => app.historyDir
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => ({}),
  listLiveDaemonSessions: async () => app.daemon,
  listInProcessFallbackTerminals: async () => app.inProcess
}))
vi.mock('../../daemon/providers/lifecycle/unlisted-live-daemon', () => ({
  findUnlistedLiveDaemon: async () => app.other
}))
const { proveWslMoveExitedInApp, wslMoveTerminalName } =
  await import('./wsl-move-exit-proof-wiring')

const FLOATING = 'global-floating-terminal@@a1'
const INSIDE = 'W:\\me\\app\\src'
const OUTSIDE = 'C:\\Users\\me'
const OTHER_PROJECT = 'repo-2::C:\\code\\other'

beforeEach(() => {
  Object.assign(app, {
    daemon: [],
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
  ['started inside', INSIDE, OUTSIDE, { verdict: 'live', terminalNames: ['Notes (Side window)'] }],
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

it('counts a folder read from the shell since its last checkpoint', async () => {
  app.daemon = [silentShell]
  save(FLOATING, OUTSIDE, OUTSIDE, INSIDE)
  await expect(prove()).resolves.toMatchObject({ verdict: 'live' })
})

it('cannot place an untagged shell saved in a Linux folder the move covers', async () => {
  app.daemon = [silentShell]
  save(FLOATING, '/home/me/app')
  await expect(prove()).resolves.toMatchObject({
    verdict: 'unverifiable',
    pauseReason: 'exit_unknown_terminal'
  })
})

const NESTED = 'repo-2::\\\\wsl.localhost\\Ubuntu\\home\\me\\notes\\site'
it.each([
  ['its own project inside a moved folder workspace', NESTED, 'W:\\me\\notes\\site\\src', 'exited'],
  ['the moved folder workspace around it', NESTED, 'W:\\me\\notes\\drafts', 'live'],
  ['a moved project', NESTED, INSIDE, 'live'],
  ['a moved project inside its own', 'repo-2::W:\\me', INSIDE, 'live']
])("judges another project's shell in %s", async (_, owner, cwd, verdict) => {
  const sessionId = `${owner}@@b2`
  app.daemon = [{ sessionId, isAlive: true, cwd }]
  await expect(prove()).resolves.toMatchObject({ verdict })
  app.daemon = [{ sessionId, isAlive: true, cwd: null }]
  save(sessionId, cwd)
  await expect(prove()).resolves.toMatchObject({ verdict })
})

it("lets another project's silent shell stay in a moved project, but not one that reports it", async () => {
  const sessionId = `repo-2::${INSIDE}@@b2`
  app.daemon = [{ sessionId, isAlive: true, cwd: null }]
  save(sessionId, INSIDE)
  await expect(prove()).resolves.toEqual({ verdict: 'exited' })
  app.daemon = [{ sessionId, isAlive: true, cwd: INSIDE }]
  await expect(prove()).resolves.toMatchObject({ verdict: 'live' })
})

it('proves nothing for a moved folder workspace whose folder is unknown', async () => {
  await expect(prove(['folder:gone'])).resolves.toMatchObject({ verdict: 'unverifiable' })
})

it('proves nothing when new terminals were allowed again during the listing', async () => {
  const isScopeFenced = vi.fn(() => false).mockReturnValueOnce(true)
  await expect(prove([], isScopeFenced)).resolves.toMatchObject({ verdict: 'unverifiable' })
})

it('refuses, by name, a shell with no known folder', async () => {
  app.daemon = [silentShell]
  await expect(prove()).resolves.toMatchObject({
    verdict: 'unverifiable',
    pauseReason: 'exit_unknown_terminal',
    terminalNames: ['Notes (Side window)']
  })
})

it('finds a shell inside a moved folder workspace', async () => {
  app.daemon = [{ ...silentShell, cwd: 'W:\\me\\notes\\2026' }]
  await expect(prove()).resolves.toMatchObject({ verdict: 'live' })
})

it('trusts the reported folder over the saved ones', async () => {
  app.daemon = [{ ...silentShell, cwd: OUTSIDE }]
  save(FLOATING, INSIDE)
  await expect(prove()).resolves.toEqual({ verdict: 'exited' })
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
