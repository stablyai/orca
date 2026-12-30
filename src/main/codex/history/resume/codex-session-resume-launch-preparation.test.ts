import * as fs from 'node:fs/promises'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAiVaultLocalResumeStartup } from '#shared/ai-vault/resume/ai-vault-resume-startup'
import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import { disposePtyIpc, installPtyIpc } from '../../../ipc/pty/register-handlers'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  getPtyHostBindings,
  noopPtyIpcSurface,
  setPtyHostBindings
} from '../../../runtime/terminal/pty/pty-host-bindings'
import {
  flushTerminalPaneAccounts,
  peekTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests
} from '../../../pty/pane/terminal-pane-account-registry'
import { getDefaultSettings, getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { resolveCodexPaneLaunchAccount } from '../../configuration/homes/codex-pane-launch-account'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
import * as names from '../bridges/codex-legacy-session-copy-name-ops'
import * as writerLocks from '../shared-store/codex-thread-writer-locks'
import { CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE } from '../../../pty/host-env/codex-home'
import {
  prepareCodexResumeHome,
  resolveCodexResumeLaunch
} from '../../../pty/host-env/codex-resume'
import { prepareWindowsCodexAccountRestart } from '../../../pty/host-env/codex-restart-runtime'
import { createCodexSessionResumeLaunchPreparation } from './codex-session-resume-launch-preparation'
import { resolveCodexHostHomeOwner } from './codex-resume-account-eligibility'
import { getOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof fs>()
  return { ...actual, link: vi.fn(actual.link) }
})

const { link, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } = fs
const THREAD_ID = '00000000-0000-4000-8000-000000001490'
const DAY_REL = join('2026', '12', '14', `rollout-2026-12-14T00-00-00-${THREAD_ID}.jsonl`)
const ROLLOUT_BYTES = `{"type":"session_meta","payload":{"id":"${THREAD_ID}"}}\n`
const NOW = 1_797_000_000_000

const dirsToClean: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  while (dirsToClean.length > 0) {
    await rm(dirsToClean.pop()!, { recursive: true, force: true })
  }
})

async function setupSeededHomes(overrides: Partial<GlobalSettings> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-r1490-'))
  dirsToClean.push(root)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  // Preparing a home installs its hooks, whose scripts live in ~/.orca.
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  const systemHome = join(root, '.codex')
  const homeA = join(root, 'codex-accounts', 'acc-a', 'home')
  const homeB = join(root, 'account-b')
  const homeC = join(root, 'account-c')
  vi.stubEnv('CODEX_HOME', systemHome)
  await Promise.all([systemHome, homeA, homeB, homeC].map((h) => mkdir(h, { recursive: true })))
  const rolloutA = join(homeA, 'sessions', DAY_REL)
  await mkdir(join(homeA, 'sessions', '2026', '12', '14'), { recursive: true })
  await writeFile(rolloutA, ROLLOUT_BYTES)
  const accounts = [homeA, homeB, homeC].map((managedHomePath, index) => ({
    id: ['acc-a', 'acc-b', 'acc-c'][index]!,
    email: ['a@example.test', 'b@example.test', 'c@example.test'][index]!,
    managedHomePath,
    createdAt: index + 1,
    updatedAt: index + 1,
    lastAuthenticatedAt: 100
  }))
  let settings: GlobalSettings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexShareHistoryAcrossAccounts: true,
    activeCodexManagedAccountId: 'acc-b',
    activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} },
    codexManagedAccounts: accounts,
    ...overrides
  }
  const selectedHome = () => {
    const id =
      settings.activeCodexManagedAccountIdsByRuntime?.host ?? settings.activeCodexManagedAccountId
    return id ? (accounts.find((a) => a.id === id)?.managedHomePath ?? null) : null
  }
  const runtimeHome = {
    getHostCodexHomePathsForSessionDiscovery: () => [homeA, homeB, homeC],
    getRetainedHostCodexHookHomePaths: () => [homeA],
    isHostSystemDefaultRealHomeSelected: () => selectedHome() === null,
    prepareAccountHistoryForPinnedHome: async () => {},
    resolveSelectedHostAccountCodexHomePathForResume: selectedHome
  }
  const deps = { getRuntimeHome: () => runtimeHome, getSettings: () => settings, now: () => NOW }
  const { prepareCodexSessionResumeForLaunch: prepare } =
    createCodexSessionResumeLaunchPreparation(deps)
  return {
    prepare,
    deps,
    args: {
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutA },
      target: { runtime: 'host' }
    } as const,
    root,
    systemHome,
    homeA,
    homeB,
    homeC,
    rolloutA,
    getSettings: deps.getSettings,
    setSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    runtimeHome
  }
}

describe('R1490 real-start Codex resume routing', () => {
  describe('restore after the terminal host lost the old process', () => {
    const bindings = getPtyHostBindings()
    const provider = getLocalPtyProvider()
    afterEach(async () => {
      disposePtyIpc()
      setPtyHostBindings({
        ...bindings,
        windowKeyOfSender: bindings.windowKeyOfSender ?? undefined
      })
      setLocalPtyProvider(provider)
      await flushTerminalPaneAccounts()
      resetTerminalPaneAccountRegistryForTests()
      await closeTestStores()
    })

    async function setup(
      record: 'history' | 'system' | 'reused' | 'changed' | 'private' | 'missing' = 'history'
    ) {
      const env = await setupSeededHomes({ automaticAccountSwitching: false })
      const system = join(env.systemHome, 'sessions')
      await rename(join(env.homeA, 'sessions'), system)
      await symlink(system, join(env.homeB, 'sessions'), 'junction')
      await symlink(system, join(env.homeC, 'sessions'), 'junction')
      const systemPath = join(system, DAY_REL)
      const leafId = '11111111-1111-4111-8111-111111111111'
      const paneKey = `t1:${leafId}`
      const history = buildAiVaultLocalResumeStartup({
        session: { agent: 'codex', sessionId: THREAD_ID, codexHome: env.homeB, cwd: env.root },
        host: { platform: process.platform, codexHome: env.homeB, liveShell: undefined },
        settings: env.getSettings(),
        embedCwd: false
      })
      const target = { runtime: 'host' } as const
      const prepared = prepareCodexResumeHome(env.prepare, {
        launchAgent: 'codex',
        providerSession: history.providerSession,
        target
      })!
      const launched = await resolveCodexResumeLaunch(history.command, prepared)
      expect(launched.codexResumeHome?.codexHomePath).toBe(env.homeB)
      const route = resolveCodexPaneLaunchAccount({
        launchCodexHomePath: launched.codexResumeHome!.codexHomePath,
        systemCodexHomePath: env.systemHome,
        settings: env.getSettings(),
        target
      })
      const row = {
        provider: 'codex',
        paneKey,
        incarnationId: 'old',
        sessionId: launched.providerSession!.id,
        accountId: route!.accountId
      }
      env.setSettings({ activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} } })
      const cwd = join(env.root, 'workspace')
      await mkdir(cwd)
      const worktreeId = `r1::${cwd}`
      const ptyId = `${worktreeId}@@aaaaaa1`
      const pane = { worktreeId, tabId: 't1', leafId }
      const providerSession = { ...env.args.providerSession, transcriptPath: systemPath }
      const rows = {
        history: row,
        system: { ...row, accountId: null },
        reused: { ...row, incarnationId: 'other' },
        changed: { ...row, sessionId: 'other' },
        private: { ...row, accountId: 'acc-a' },
        missing: undefined
      }
      const registry = join(env.root, 'terminal-pane-accounts.json')
      await writeFile(registry, JSON.stringify({ version: 1, panes: { [ptyId]: rows[record] } }))
      resetTerminalPaneAccountRegistryForTests()
      testState.dir = env.root
      const store = createStore()
      store.addRepo({ id: 'r1', path: cwd, displayName: 'w', badgeColor: '#000000', addedAt: 1 })
      const tab = { title: 'Terminal', customTitle: null, color: null, sortOrder: 0, createdAt: 1 }
      store.parts.sessionSnapshots.setWorkspaceSession({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId,
        tabsByWorktree: { [worktreeId]: [{ ...tab, id: 't1', ptyId, worktreeId }] },
        terminalLayoutsByTabId: {
          t1: {
            root: { type: 'leaf', leafId },
            activeLeafId: leafId,
            expandedLeafId: null,
            ptyIdsByLeafId: { [leafId]: ptyId }
          }
        },
        terminalPtyIncarnationsByPaneKey: { [paneKey]: 'old' },
        sleepingAgentSessionsByPaneKey: {
          [paneKey]: {
            paneKey,
            tabId: 't1',
            worktreeId,
            agent: 'codex',
            providerSession,
            prompt: 'x',
            state: 'done',
            capturedAt: 1,
            updatedAt: 1,
            origin: 'live'
          }
        }
      })
      const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
      setPtyHostBindings({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the window invokes only the registered spawn handler.
        ipc: {
          ...noopPtyIpcSurface,
          handle: (key: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
            handlers.set(key, handler)
        } as typeof noopPtyIpcSurface
      })
      const starts: (string | undefined)[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host only probes the old terminal and starts a replacement.
      setLocalPtyProvider({
        spawn: async (options: PtySpawnOptions) => {
          if (options.attachOnly) {
            throw new SessionNotFoundError(options.sessionId ?? '')
          }
          starts.push(options.env?.CODEX_HOME)
          return { id: `${worktreeId}@@new${starts.length}`, incarnationId: 'new' }
        },
        listProcesses: async () => [],
        hasPty: () => false,
        onData: () => () => {},
        onExit: () => () => {},
        onReplay: () => () => {}
      } as unknown as IPtyProvider)
      const runtime = new OrcaRuntimeService(store, undefined, {
        getAgentProviderSessionRowsForPane: () => [],
        getPaneAgentIdentity: (key, saved) =>
          paneAgentIdentity({ paneKey: key, worktreeId, savedRecord: saved ?? undefined })
      })
      Object.assign(runtime, {
        openAgentSessionRecordStore: async () => ({
          listConversations: () => [],
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
        })
      })
      vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
        id: worktreeId,
        path: cwd,
        connectionId: null,
        repo: store.getRepo('r1') ?? null,
        folderWorkspace: null
      })
      installPtyIpc({
        runtime,
        store,
        getSettings: env.getSettings,
        getSelectedCodexHomePath: () => env.homeC,
        options: { prepareCodexSessionResume: env.prepare }
      })
      const main = () => runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane)
      const window = (transcriptPath = systemPath) =>
        handlers.get('pty:spawn')!(undefined, {
          ...pane,
          cols: 80,
          rows: 24,
          cwd,
          sessionId: ptyId,
          launchAgent: 'codex',
          command: `codex resume ${THREAD_ID}`,
          resumeOrigin: 'saved',
          resumeProviderSession: { ...providerSession, transcriptPath },
          env: { ORCA_PANE_KEY: paneKey, ORCA_TAB_ID: 't1', ORCA_WORKTREE_ID: worktreeId }
        })
      return { env, starts, main, window, ptyId }
    }

    it.each(['main', 'window'] as const)(
      'keeps the History account through %s restore and retires the old record',
      async (lane) => {
        const test = await setup()
        await test[lane]()
        expect(test.starts).toEqual([test.env.homeB])
        expect(peekTerminalPaneAccount(test.ptyId)).toBeNull()
      }
    )

    it.each(['main', 'window'] as const)(
      'refuses twice on %s and uses B once available again',
      async (lane) => {
        const test = await setup()
        const { env, starts } = test
        const accounts = env.getSettings().codexManagedAccounts
        env.setSettings({ codexManagedAccounts: accounts.filter((a) => a.id !== 'acc-b') })
        await expect(test[lane]()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        await expect(test[lane]()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        env.setSettings({ codexManagedAccounts: accounts })
        const trusted = vi
          .spyOn(env.runtimeHome, 'getHostCodexHomePathsForSessionDiscovery')
          .mockReturnValue([env.homeC])
        await expect(test[lane]()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        trusted.mockRestore()
        await test[lane]()
        expect(starts).toEqual([env.homeB])
      }
    )

    it('uses a healthy account read delivered after the main thread was busy', async () => {
      const { env, window, starts } = await setup()
      const read = names.lstatIfPresent
      vi.spyOn(names, 'lstatIfPresent').mockImplementation(async (path) => {
        if (path !== join(env.homeB, 'sessions', DAY_REL)) {
          return read(path)
        }
        await nextTurn()
        const pending = read(path)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200)
        return pending
      })
      await window()
      expect(starts).toEqual([env.homeB])
    })

    it.each(['EACCES', 'timeout'])(
      'retains the record after a private file %s',
      async (failure) => {
        const { env, window, starts, ptyId } = await setup()
        const entered = Promise.withResolvers<void>()
        const held = Promise.withResolvers<void>()
        const file = await names.lstatIfPresent(join(env.homeB, 'sessions', DAY_REL))
        vi.spyOn(names, 'lstatIfPresent')
          .mockResolvedValueOnce(file)
          .mockImplementationOnce(async () => {
            entered.resolve()
            await held.promise
            return file
          })
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          const refused = expect(window()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
          await entered.promise
          if (failure === 'timeout') {
            await vi.advanceTimersByTimeAsync(500)
            await refused
            await expect(window()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
          } else {
            held.reject(Object.assign(new Error(failure), { code: failure }))
          }
          await refused
          expect(peekTerminalPaneAccount(ptyId)?.accountId).toBe('acc-b')
        } finally {
          held.resolve()
          vi.useRealTimers()
          await nextTurn()
        }
        await window()
        expect(starts).toEqual([env.homeB])
      }
    )

    it.each(['system', 'missing', 'changed', 'reused', 'private'] as const)(
      'uses System for a %s record',
      async (record) => {
        const { window, starts, env } = await setup(record)
        if (record === 'private') {
          await mkdir(join(env.homeA, 'sessions', '2026', '12', '14'), { recursive: true })
          await writeFile(env.rolloutA, ROLLOUT_BYTES)
        }
        await window()
        expect(starts).toEqual([env.systemHome])
      }
    )
    it('preserves a custom home', async () => {
      const { window, starts, env } = await setup()
      await window(join(env.homeC, 'sessions', DAY_REL))
      expect(starts).toEqual([env.homeC])
    })
    it('follows automatic selection', async () => {
      const { main, starts, env } = await setup()
      env.setSettings({ automaticAccountSwitching: true })
      await main()
      expect(starts).toEqual([env.homeC])
    })
  })

  it.each([false, true])(
    'limits private reads and rechecks queued accounts (removed %s)',
    async (removed) => {
      const env = await setupSeededHomes({
        automaticAccountSwitching: false,
        codexShareHistoryAcrossAccounts: false
      })
      const transcriptPath = join(env.systemHome, 'sessions', DAY_REL)
      await mkdir(dirname(transcriptPath), { recursive: true })
      await link(env.rolloutA, transcriptPath)
      for (const home of [env.homeB, env.homeC]) {
        await symlink(join(env.homeA, 'sessions'), join(home, 'sessions'), 'junction')
      }
      const providerSession = { ...env.args.providerSession, transcriptPath }
      const start = (savedCodexAccountId?: string) =>
        env.prepare({ ...env.args, savedCodexAccountId, providerSession })
      vi.spyOn(names, 'sameFile').mockImplementationOnce(() => {
        throw new Error('identity unavailable')
      })
      await expect(start('acc-a')).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      const read = names.lstatIfPresent
      const system = await read(transcriptPath)
      const held = Promise.withResolvers<void>()
      const opened: string[] = []
      vi.spyOn(names, 'lstatIfPresent').mockImplementation(async (path) => {
        if (path === transcriptPath) {
          return system
        }
        opened.push(path)
        await held.promise
        return read(path)
      })
      const repairs = ['acc-a', 'acc-a', 'acc-b', 'acc-c'].map(async (id) => {
        const result = await start(id).catch((error: Error) => error)
        return result instanceof Error
          ? result.message
          : result?.outcome === 'resume' && result.codexHomePath
      })
      const ordinary = await start()
      expect(opened).toEqual([env.rolloutA])
      if (removed) {
        const codexManagedAccounts = env.getSettings().codexManagedAccounts.slice(0, 2)
        env.setSettings({ codexManagedAccounts })
        held.resolve()
      }
      const results = await Promise.all(repairs)
      expect(ordinary).toMatchObject({ codexHomePath: env.systemHome })
      if (removed) {
        expect(results).toEqual([
          env.homeA,
          env.homeA,
          env.homeB,
          CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
        ])
      } else {
        held.reject(new Error('late read error'))
        await nextTurn()
        expect(opened).toEqual([env.rolloutA, join(env.homeB, 'sessions', DAY_REL)])
        expect(results).toEqual(Array(4).fill(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE))
        await expect(start('acc-a')).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        expect(opened).toHaveLength(3)
      }
    }
  )

  it('can finish a missing rollout lookup after account discovery goes offline', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    await rm(env.rolloutA)
    env.runtimeHome.getHostCodexHomePathsForSessionDiscovery = () => {
      env.runtimeHome.getHostCodexHomePathsForSessionDiscovery = () => {
        throw new Error('account storage offline')
      }
      return [env.homeA]
    }
    expect(await env.prepare(env.args)).toMatchObject({ outcome: 'fresh' })
  })

  it('refuses a removed account on wake but moves shared history on explicit Restart', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    await rename(join(env.homeA, 'sessions'), join(env.systemHome, 'sessions'))
    await symlink(join(env.systemHome, 'sessions'), join(env.homeA, 'sessions'), 'junction')
    env.setSettings({
      codexManagedAccounts: env.getSettings().codexManagedAccounts.filter((a) => a.id !== 'acc-a')
    })
    env.runtimeHome.getHostCodexHomePathsForSessionDiscovery = () => [env.homeB, env.homeC]
    const { prepare, args } = env
    await expect(prepare(args)).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
    expect(await prepare({ ...args, useSelectedAccount: true })).toMatchObject({
      outcome: 'resume',
      codexHomePath: env.homeB
    })
    env.setSettings({ automaticAccountSwitching: true })
    expect(await prepare(args)).toMatchObject({ outcome: 'resume', codexHomePath: env.homeB })
  })

  it.each(['saved', 'listed'])('keeps the account when the %s home is a link', async (side) => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const alias = join(env.root, 'alias')
    await mkdir(alias)
    await symlink(join(env.root, 'codex-accounts'), join(alias, 'codex-accounts'), 'junction')
    const linked = join(alias, 'codex-accounts', 'acc-a', 'home')
    const listed = side === 'listed' ? linked : env.homeA
    const saved = side === 'saved' ? linked : env.homeA
    env.setSettings({
      codexManagedAccounts: env
        .getSettings()
        .codexManagedAccounts.map((a) => (a.id === 'acc-a' ? { ...a, managedHomePath: listed } : a))
    })
    env.runtimeHome.getHostCodexHomePathsForSessionDiscovery = () => [listed]
    const transcriptPath = join(saved, 'sessions', DAY_REL)
    const launch = () =>
      env.prepare({
        ...env.args,
        providerSession: { ...env.args.providerSession, transcriptPath }
      })
    const expected = {
      outcome: 'resume',
      codexHomePath: listed,
      transcriptPath: join(listed, 'sessions', DAY_REL)
    }
    await rename(join(env.homeA, 'sessions'), join(env.systemHome, 'sessions'))
    await symlink(join(env.systemHome, 'sessions'), join(env.homeA, 'sessions'), 'junction')
    expect(await launch()).toMatchObject(expected)
    env.setSettings({ codexShareHistoryAcrossAccounts: false })
    await rm(join(env.homeA, 'sessions'))
    expect(await launch()).toMatchObject(expected)
    expect(await readFile(env.rolloutA, 'utf8')).toBe(ROLLOUT_BYTES)
    expect(await launch()).toMatchObject(expected)
  })

  it.runIf(process.platform === 'linux')(
    'uses System only for unsupported Linux links after unsharing',
    async () => {
      const env = await setupSeededHomes({
        automaticAccountSwitching: false,
        codexShareHistoryAcrossAccounts: false
      })
      await rename(join(env.homeA, 'sessions'), join(env.systemHome, 'sessions'))
      const launch = (code: string) => {
        const error = Object.assign(new Error(code), { code })
        vi.mocked(link).mockRejectedValueOnce(error).mockRejectedValueOnce(error)
        return env.prepare(env.args)
      }
      await expect(launch('EACCES')).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      expect(await launch('EPERM')).toMatchObject({
        outcome: 'resume',
        codexHomePath: env.systemHome
      })
    }
  )

  it.each(['compressed', 'archived', 'blocked'])(
    'keeps the account after unsharing with %s history',
    async (kind) => {
      const env = await setupSeededHomes({
        automaticAccountSwitching: false,
        codexShareHistoryAcrossAccounts: false
      })
      const tail =
        kind === 'archived'
          ? join('archived_sessions', basename(DAY_REL))
          : join('sessions', DAY_REL + (kind === 'compressed' ? '.zst' : ''))
      const system = join(env.systemHome, tail)
      await mkdir(dirname(system), { recursive: true })
      await rename(env.rolloutA, system)

      const launch = () => env.prepare(env.args)
      if (kind === 'blocked') {
        const release = await holdCodexRolloutForDeletion(system)
        try {
          await expect(launch()).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        } finally {
          release()
        }
        return
      }
      expect(await launch()).toMatchObject({ outcome: 'resume', codexHomePath: env.homeA })
      expect(await readFile(join(env.homeA, tail), 'utf8')).toBe(ROLLOUT_BYTES)
    }
  )

  it('restores the missing account name after sharing stops and warns if both names are gone', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const systemPath = join(env.systemHome, 'sessions', DAY_REL)
    await mkdir(join(env.systemHome, 'sessions', '2026', '12', '14'), { recursive: true })
    await writeFile(systemPath, ROLLOUT_BYTES)
    await rm(env.rolloutA)
    const { prepare, args } = env
    expect(await prepare({ ...args, savedCodexAccountId: 'acc-a' })).toMatchObject({
      outcome: 'resume',
      transcriptPath: systemPath
    })
    env.setSettings({ codexShareHistoryAcrossAccounts: false })
    expect(await prepare(args)).toMatchObject({
      outcome: 'resume',
      codexHomePath: env.homeA,
      transcriptPath: env.rolloutA
    })
    const { dev, ino } = await stat(systemPath, { bigint: true })
    expect(await stat(env.rolloutA, { bigint: true })).toMatchObject({ dev, ino })
    expect(await prepare({ ...args, useSelectedAccount: true })).toMatchObject({
      codexHomePath: env.homeA
    })
    await rm(env.rolloutA)
    await mkdir(env.rolloutA)
    const launch = () =>
      resolveCodexResumeLaunch(
        `codex resume ${THREAD_ID}`,
        prepareCodexResumeHome(prepare, { ...args, launchAgent: 'codex' })!
      )
    const notice = { codexResumeHome: null, droppedResumeArgv: true, notifyResumeUnavailable: true }
    expect(await launch()).toMatchObject(notice)
    env.setSettings({ codexShareHistoryAcrossAccounts: true })
    expect(await prepare(args)).toMatchObject({ outcome: 'fresh', claimedCodexProvenance: true })
    env.setSettings({ codexShareHistoryAcrossAccounts: false })
    await rm(env.rolloutA, { recursive: true })
    await rm(systemPath)
    expect(await launch()).toMatchObject(notice)
    env.setSettings({ automaticAccountSwitching: true })
    await expect(prepare({ ...args, useSelectedAccount: true })).rejects.toThrow(
      CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
    )
  })

  it('does not seed a discovered path on an ID-only History launch', async () => {
    const env = await setupSeededHomes({ automaticAccountSwitching: false })
    const launch = prepareCodexResumeHome(env.prepare, {
      launchAgent: 'codex',
      providerSession: { key: 'session_id', id: THREAD_ID },
      target: { runtime: 'host' }
    })!
    const result = await resolveCodexResumeLaunch(`codex resume ${THREAD_ID}`, launch)
    expect(result.codexResumeHome?.transcriptPath).toBe(env.rolloutA)
    expect(result.providerSession?.transcriptPath).toBeUndefined()
  })

  it('moves unbridged, bridged, and healthy-origin rollouts to the eligible selected home with exact bytes', async () => {
    const env = await setupSeededHomes({ pausedAccounts: { codex: ['acc-a'] } })
    const cachedAccountUsage = vi.fn(() => new Map())
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        ...env.deps,
        getRateLimits: () => ({ cachedAccountUsage })
      })

    // Unbridged paused source A -> moves to eligible selected B.
    const moved = await prepare(env.args)
    expect(moved).toMatchObject({ outcome: 'resume', codexHomePath: env.homeB })
    const rolloutB = join(env.homeB, 'sessions', DAY_REL)
    expect(await readFile(rolloutB, 'utf8')).toBe(ROLLOUT_BYTES)
    expect(
      resolveCodexPaneLaunchAccount({
        launchCodexHomePath: env.homeB,
        systemCodexHomePath: env.systemHome,
        settings: env.getSettings(),
        target: { runtime: 'host' }
      })
    ).toEqual({ selectionKey: 'host', accountId: 'acc-b', homeRoute: 'account-home' })

    // Healthy/recovered source A + bridged alias -> still follows current C on real start.
    env.setSettings({
      pausedAccounts: {},
      activeCodexManagedAccountId: 'acc-c',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
    })
    const tail = DAY_REL.replace('T00-00-00', 'T00-00-01')
    const bridged = join(env.homeA, 'sessions', tail)
    await link(env.rolloutA, bridged)
    const movedToC = await prepare({
      providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: bridged },
      target: { runtime: 'host' }
    })
    expect(movedToC).toMatchObject({ outcome: 'resume', codexHomePath: env.homeC })
    expect(await readFile(join(env.homeC, 'sessions', tail), 'utf8')).toBe(ROLLOUT_BYTES)
    expect(cachedAccountUsage).toHaveBeenCalledWith('codex', true)
  })

  it('advances a blocked current selection once when a successor exists, and refuses when none can commit', async () => {
    const env = await setupSeededHomes({
      accountCooldowns: { codex: { 'acc-b': NOW + 60_000 } }
    })
    const advanceBlockedSelection = vi.fn(async () => {
      env.setSettings({
        activeCodexManagedAccountId: 'acc-c',
        activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
      })
      return true
    })
    const { prepareCodexSessionResumeForLaunch: prepare } =
      createCodexSessionResumeLaunchPreparation({
        ...env.deps,
        advanceBlockedSelection
      })

    const advanced = await prepare(env.args)
    expect(advanceBlockedSelection).toHaveBeenCalledTimes(1)
    expect(advanced).toMatchObject({ outcome: 'resume', codexHomePath: env.homeC })

    // No eligible successor -> refuses before dispatch instead of starting fresh.
    env.setSettings({
      accountCooldowns: { codex: { 'acc-b': NOW + 60_000, 'acc-c': NOW + 60_000 } }
    })
    const noopAdvance = vi.fn(async () => false)
    const blockedPrep = createCodexSessionResumeLaunchPreparation({
      ...env.deps,
      advanceBlockedSelection: noopAdvance
    })
    await expect(blockedPrep.prepareCodexSessionResumeForLaunch(env.args)).rejects.toThrow(
      CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
    )
    expect(noopAdvance).toHaveBeenCalledTimes(1)
  })

  it('respects sharing-off/private-history: allows eligible origin without copying, refuses blocked origin without copying', async () => {
    const env = await setupSeededHomes({ codexShareHistoryAcrossAccounts: false })

    // Eligible origin A stays on A; nothing is copied into selected B.
    const eligible = await env.prepare(env.args)
    expect(eligible).toMatchObject({ outcome: 'resume', codexHomePath: env.homeA })
    await expect(stat(join(env.homeB, 'sessions', DAY_REL))).rejects.toThrow()

    // Blocked origin A with sharing off refuses rather than copying across isolated homes.
    env.setSettings({ pausedAccounts: { codex: ['acc-a'] } })
    await expect(env.prepare(env.args)).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
    await expect(stat(join(env.homeB, 'sessions', DAY_REL))).rejects.toThrow()

    // Turning sharing off mid-await while advancing blocked selection refuses without copying.
    env.setSettings({
      codexShareHistoryAcrossAccounts: true,
      pausedAccounts: {},
      accountCooldowns: { codex: { 'acc-b': NOW + 60_000 } }
    })
    const midTogglePrep = createCodexSessionResumeLaunchPreparation({
      ...env.deps,
      advanceBlockedSelection: async () => {
        env.setSettings({
          codexShareHistoryAcrossAccounts: false,
          activeCodexManagedAccountId: 'acc-c',
          activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
        })
        return true
      }
    })
    await expect(midTogglePrep.prepareCodexSessionResumeForLaunch(env.args)).rejects.toThrow(
      CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
    )
    await expect(stat(join(env.homeC, 'sessions', DAY_REL))).rejects.toThrow()

    // Missing rollout on ordinary open falls back to fresh; explicit account move refuses.
    const missingPath = join(env.homeA, 'sessions', '2026', '12', '14', 'rollout-missing.jsonl')
    env.setSettings({
      codexShareHistoryAcrossAccounts: true,
      accountCooldowns: {},
      activeCodexManagedAccountId: 'acc-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} }
    })
    const missing = {
      ...env.args,
      providerSession: { ...env.args.providerSession, transcriptPath: missingPath }
    }
    expect(await env.prepare(missing)).toEqual({ outcome: 'fresh', claimedCodexProvenance: true })
    await expect(env.prepare({ ...missing, useSelectedAccount: true })).rejects.toThrow(
      CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
    )

    // Legacy shared runtime home resolves owner from selected host account, not unknown.
    expect(
      resolveCodexHostHomeOwner(getOrcaManagedCodexHomePath(), env.systemHome, env.getSettings())
    ).toBe('acc-b')
  })

  it('catches selection drift in validateDispatch, rejects divergent target history, preserves automatic-off and WSL bypass', async () => {
    const env = await setupSeededHomes()

    const prepared = await env.prepare(env.args)
    expect(prepared?.outcome).toBe('resume')
    if (prepared?.outcome === 'resume') {
      // Manual switch before dispatch -> validateDispatch refuses synchronously.
      env.setSettings({
        activeCodexManagedAccountId: 'acc-c',
        activeCodexManagedAccountIdsByRuntime: { host: 'acc-c', wsl: {} }
      })
      expect(() => prepared.validateDispatch?.(env.homeB)).toThrow(
        CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE
      )
    }

    // Divergent target rollout is never overwritten.
    const divergentC = join(env.homeC, 'sessions', DAY_REL)
    await mkdir(join(env.homeC, 'sessions', '2026', '12', '14'), { recursive: true })
    await writeFile(divergentC, '{"divergent":true}\n')
    await expect(env.prepare(env.args)).rejects.toThrow('different rollout')
    expect(await readFile(divergentC, 'utf8')).toBe('{"divergent":true}\n')

    // WSL bypasses host resume preparation.
    expect(
      await env.prepare({
        providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' }
      })
    ).toBeNull()

    // Automatic switching off preserves origin home even when paused.
    env.setSettings({
      automaticAccountSwitching: false,
      pausedAccounts: { codex: ['acc-a'] },
      activeCodexManagedAccountId: 'acc-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acc-b', wsl: {} }
    })
    const manual = await env.prepare(env.args)
    expect(manual).toMatchObject({ outcome: 'resume', codexHomePath: env.homeA })
  })

  it('refuses blocked Windows old-home fallback after stop so failedStart preserves the saved thread', async () => {
    const env = await setupSeededHomes({ pausedAccounts: { codex: ['acc-a'] } })
    const realPlatform = process.platform
    vi.spyOn(writerLocks, 'startCodexThreadLockProbe')
      .mockResolvedValueOnce({ answer: 'held' })
      .mockResolvedValueOnce(null)
    await mkdir(join(env.homeA, writerLocks.WRITER_LOCKS), { recursive: true })
    let stopped = false
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      await expect(
        prepareWindowsCodexAccountRestart({
          replacesPtyId: 'pty-old',
          resumeProviderSession: { key: 'session_id', id: THREAD_ID, transcriptPath: env.rolloutA },
          command: `codex resume ${THREAD_ID}`,
          shareHistoryAcrossAccounts: true,
          prepareCodexResumeHome: (args) => prepareCodexResumeHome(env.prepare, args),
          stop: async () => {
            stopped = true
          },
          hasStopResult: () => stopped
        })
      ).rejects.toThrow(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      expect(stopped).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    }
  })
})
