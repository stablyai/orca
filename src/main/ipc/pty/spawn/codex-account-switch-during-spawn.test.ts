import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildCustomCliStartupPlan } from '#shared/agent-launch/custom-cli-agents'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import {
  _internals as paneAccountRegistryInternals,
  readCodexPaneAccount
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { getOrcaManagedCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { setLocalPtyProvider } from '../../../providers/pty/registry'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'
import { disposePtyIpc, installPtyIpc } from '../register-handlers'

type Handler = (event: unknown, args: unknown) => Promise<{ id: string }>

let dir: string
let store: Store
let givenHome: string | undefined
let wrapperHome: string | undefined
let profileContentsAtSpawn: string[] | undefined
let startFromWindow: Handler
let runtime: OrcaRuntimeService

const homeOf = (id: string) => join(dir, 'accounts', id, 'home')
const select = (id: string | null) =>
  store.updateSettings({
    activeCodexManagedAccountId: id,
    activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
  })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-codex-switch-spawn-'))
  testState.dir = join(dir, 'user-data')
  mkdirSync(testState.dir)
  vi.stubEnv('ORCA_USER_DATA_PATH', testState.dir)
  vi.stubEnv('HOME', join(dir, 'home'))
  vi.stubEnv('USERPROFILE', join(dir, 'home'))
  vi.stubEnv('CODEX_HOME', undefined)
  store = createStore()
  store.addRepo(makeRepo({ id: 'r1', path: dir }))
  store.updateSettings({
    codexManagedAccounts: ['acc-a', 'acc-b'].map((id) => ({
      id,
      email: `${id}@example.test`,
      managedHomePath: homeOf(id),
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
  })
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: () => {},
    removeHandler: () => {},
    removeAllListeners: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration uses only these four members.
  setPtyHostBindings({ ipc } as unknown as Parameters<typeof setPtyHostBindings>[0])
  const provider = {
    spawn: async (options: PtySpawnOptions) => {
      givenHome = options.env?.CODEX_HOME
      wrapperHome = options.env?.ORCA_CODEX_HOME
      profileContentsAtSpawn =
        givenHome && existsSync(givenHome) ? readdirSync(givenHome) : undefined
      // Another window switches while the process is starting.
      select('acc-b')
      return { id: options.sessionId!, incarnationId: 'inc-1' }
    },
    listProcesses: async () => [],
    hasPty: () => false,
    onData: () => () => {},
    onExit: () => () => {},
    onReplay: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh start reaches only these members.
  setLocalPtyProvider(provider as unknown as IPtyProvider)
  runtime = new OrcaRuntimeService(store)
  installPtyIpc({
    runtime,
    store,
    getSettings: () => store.getSettings(),
    options: {
      prepareCodexSessionResume: async ({ providerSession }) => ({
        outcome: 'resume',
        codexHomePath: getOrcaManagedCodexHomePath(),
        transcriptPath: providerSession.transcriptPath,
        reconcileSharedRuntimeAuth: true
      })
    },
    getSelectedCodexHomePath: (_target, _env, options) => {
      if (options?.launchesCodex) {
        return getOrcaManagedCodexHomePath()
      }
      const id = store.getSettings().activeCodexManagedAccountId
      return id ? homeOf(id) : null
    }
  })
  startFromWindow = handlers.get('pty:spawn')!
})

afterEach(async () => {
  syncCustomCliProcessConfigs([])
  disposePtyIpc()
  await closeTestStores()
  paneAccountRegistryInternals.resetCache()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it.each([
  ['a window', 'acc-a', undefined, 'acc-a'],
  ['a window', null, undefined, null],
  ['a window', 'acc-a', ['CODEX_HOME', 'ORCA_CODEX_HOME'], null],
  ['the runtime', 'acc-a', undefined, 'acc-a'],
  ['the runtime', null, undefined, null],
  ['the runtime', 'acc-a', ['CODEX_HOME', 'ORCA_CODEX_HOME'], null]
])('%s start on %s without %s records %s', async (from, selected, envToDelete, account) => {
  select(selected)
  const args = { cols: 80, rows: 24, cwd: dir, worktreeId: `r1::${dir}`, envToDelete }

  const { id } =
    from === 'a window'
      ? await startFromWindow(undefined, args)
      : await runtime.parts.ptyHost.ptyController!.spawn!(args)

  expect(givenHome).toBe(account ? homeOf(account) : undefined)
  expect(await readCodexPaneAccount(id)).toMatchObject({ selectionKey: 'host', accountId: account })
})

it.each(['window', 'runtime'])(
  'keeps a custom Codex profile separate from the selected account on a %s start',
  async (from) => {
    select('acc-a')
    const profile = {
      id: 'codex-work',
      name: 'Codex work',
      command: 'codex',
      args: [],
      env: { CODEX_HOME: from === 'window' ? '~/.codex-work' : join(dir, 'work') }
    }
    syncCustomCliProcessConfigs([profile])
    const plan = buildCustomCliStartupPlan(profile, { platform: process.platform })
    const home = from === 'window' ? `${join(dir, 'home')}/.codex-work` : profile.env.CODEX_HOME
    // A nested launch can inherit the very same path as Orca's own override.
    if (from === 'window') {
      plan.env.ORCA_CODEX_HOME = home
    } else {
      vi.stubEnv('ORCA_CODEX_HOME', home)
    }
    const args = {
      cols: 80,
      rows: 24,
      cwd: dir,
      worktreeId: `r1::${dir}`,
      command: plan.launchCommand,
      env: plan.env
    }
    expect(existsSync(home)).toBe(false)
    const { id } =
      from === 'window'
        ? await startFromWindow(undefined, args)
        : await runtime.parts.ptyHost.ptyController!.spawn!(args)

    expect(givenHome).toBe(home)
    expect(profileContentsAtSpawn).toEqual([])
    expect(wrapperHome).toBeUndefined()
    expect(await readCodexPaneAccount(id)).toBeUndefined()
  }
)

it('keeps the transcript path when the shared home has no account record', async () => {
  select(null)
  const home = getOrcaManagedCodexHomePath()
  const id = '00000000-0000-4000-8000-000000001490'
  const transcriptPath = join(
    home,
    'sessions',
    '2026',
    '12',
    '14',
    `rollout-2026-12-14T00-00-00-${id}.jsonl`
  )
  const result = await startFromWindow(undefined, {
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId: `r1::${dir}`,
    launchAgent: 'codex',
    command: `codex resume ${id}`,
    resumeProviderSession: { key: 'session_id', id, transcriptPath }
  })
  expect(givenHome).toBe(home)
  expect(await readCodexPaneAccount(result.id)).toBeUndefined()
  expect(result).toMatchObject({ resumeProviderSession: { id, transcriptPath } })
})
