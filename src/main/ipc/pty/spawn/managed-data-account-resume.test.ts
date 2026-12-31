import { prepareAiVaultSessionResume } from '../../ai-vault/ai-vault-resume'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { AI_VAULT_METHODS } from '../../../runtime/rpc/methods/history/ai-vault'
import { reopenWorkerTerminal } from '../../../runtime/rpc/methods/orchestration/worker/follow-up/worker-follow-up-placement'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { setLocalPtyProvider } from '../../../providers/pty/registry'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'
import { disposePtyIpc, installPtyIpc } from '../register-handlers'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { findDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type {
  SleepingAgentLaunchConfig,
  AgentProviderSessionMetadata
} from '#shared/agent-session/lifecycle/agent-session-resume'

type Handler = (event: unknown, args: unknown) => Promise<PtySpawnResult>
let liveId: string | undefined
let dir: string
let store: Store
let started: Record<string, string>[]
let startFromWindow: Handler
let runtime: OrcaRuntimeService

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const root = () => join(testState.dir, 'managed-data-accounts')
function seed(provider: string) {
  const ids = [A, B]
  for (const id of ids) {
    mkdirSync(join(root(), provider, id, 'data'), { recursive: true, mode: 0o700 })
  }
  writeFileSync(
    join(root(), provider, 'accounts.json'),
    JSON.stringify({
      accounts: ids.map((id) => ({ id, label: id.slice(0, 1), integrations: [], createdAt: 1 })),
      activeAccountId: null
    }),
    { mode: 0o600 }
  )
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-account-resume-')))
  testState.dir = join(dir, 'user-data')
  mkdirSync(testState.dir)
  vi.stubEnv('ORCA_USER_DATA_PATH', testState.dir)
  vi.stubEnv('HOME', join(dir, 'home'))
  vi.stubEnv('USERPROFILE', join(dir, 'home'))
  store = createStore()
  store.addRepo(makeRepo({ id: 'r1', path: dir }))
  started = []
  liveId = undefined
  const handlers = new Map<string, Handler>()
  const bindings = {
    ipc: {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      on: () => {},
      removeHandler: () => {},
      removeAllListeners: () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration uses only these four members.
  setPtyHostBindings(bindings as unknown as Parameters<typeof setPtyHostBindings>[0])
  const pty = {
    spawn: async (options: PtySpawnOptions) => {
      started.push({ ...options.env })
      return {
        id: options.sessionId!,
        incarnationId: `inc-${started.length}`,
        ...(options.sessionId === liveId ? { isReattach: true } : {})
      }
    },
    probePtyLiveness: async (id: string) => id === liveId,
    listProcesses: async () => [],
    hasPty: (id: string) => id === liveId,
    onData: () => () => {},
    onExit: () => () => {},
    onReplay: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only spawn and liveness are exercised.
  setLocalPtyProvider(pty as unknown as IPtyProvider)
  runtime = new OrcaRuntimeService(store)
  installPtyIpc({
    runtime,
    store,
    getSettings: () => store.getSettings(),
    options: {},
    getSelectedCodexHomePath: () => null
  })
  startFromWindow = handlers.get('pty:spawn')!
})

afterEach(async () => {
  disposePtyIpc()
  await closeTestStores()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function workerReopen() {
  const id = `r1::${dir}`
  vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id,
    path: dir,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  seed('devin')
  return (requestId: string) =>
    reopenWorkerTerminal(
      runtime.parts.mobileTerminals,
      id,
      {
        agent: 'devin',
        captureHostId: 'local',
        providerSession: { key: 'session_id', id: B },
        launchConfig: { agentArgs: '', agentEnv: { ORCA_DATA_ACCOUNT_ID: A } }
      },
      requestId
    )
}

it('reports the removed account to a worker coordinator without launching a replacement', async () => {
  const reopen = workerReopen()
  await getManagedDataAccountService().remove('devin', A)
  await expect(reopen('follow-up')).rejects.toMatchObject({
    code: 'worker_reopen_failed',
    message: expect.stringContaining('Devin account removed')
  })
  expect(started).toHaveLength(0)
})

function makeUnreadable(provider: string) {
  const file = join(root(), provider, 'accounts.json')
  const original = readFileSync(file)
  writeFileSync(file, '{')
  return () => writeFileSync(file, original)
}

it('releases a refused worker conversation so a new request can reopen it after repair', async () => {
  const reopen = workerReopen()
  const repair = makeUnreadable('devin')
  await expect(reopen('first')).rejects.toMatchObject({
    code: 'worker_reopen_failed',
    message: expect.stringContaining("Couldn't read the Devin account")
  })
  expect(started).toHaveLength(0)
  expect(Object.values(store.getWorkspaceSession().tabsByWorktree ?? {}).flat()).toHaveLength(0)
  repair()
  await reopen('second')
  expect(started).toHaveLength(1)
})

const agents = [
  ['opencode', 'opencode'],
  ['opencode2', 'opencode'],
  ['devin', 'devin'],
  ['muse', 'muse']
] as const

it.each(agents)(
  'checks %s History before creating a tab over IPC and RPC',
  async (agent, provider) => {
    seed(provider)
    const file = { opencode: 'opencode.db', devin: 'cli/sessions.db', muse: 'sessions/x/s.jsonl' }[
      provider
    ]
    const managed = join(root(), provider, A, 'data', provider, file)
    const before = structuredClone(store.getWorkspaceSession())
    const dispatcher = new RpcDispatcher({ runtime, methods: AI_VAULT_METHODS })
    async function prepare(filePath = managed) {
      const params = {
        agent,
        sessionId: 'ses_1',
        filePath,
        codexHome: null,
        executionHostId: 'local' as const
      }
      const ipc = await prepareAiVaultSessionResume(params, {}).then(
        () => 'ok',
        (e: Error) => e.message
      )
      const rpc = await dispatcher.dispatch({
        id: '1',
        authToken: 't',
        method: 'aiVault.prepareSessionResume',
        params
      })
      return [ipc, rpc.ok ? 'ok' : rpc.error.message]
    }
    expect(await prepare()).toEqual(['ok', 'ok'])
    const repair = makeUnreadable(provider)
    const unreadable = expect.stringMatching(/^Couldn't read the /)
    expect.soft(await prepare()).toEqual([unreadable, unreadable])
    expect(await prepare(join(dir, 'home', '.local', 'share', provider, file))).toEqual([
      'ok',
      'ok'
    ])
    repair()
    expect(await prepare()).toEqual(['ok', 'ok'])
    await getManagedDataAccountService().remove(provider, A)
    const removed = expect.stringContaining('account removed')
    expect.soft(await prepare()).toEqual([removed, removed])
    expect(store.getWorkspaceSession()).toEqual(before)
    expect(started).toHaveLength(0)
  }
)

for (const lane of ['window', 'runtime'] as const) {
  it.each(agents)(
    `${lane} %s keeps the conversation on its original account`,
    async (agent, provider) => {
      const start = async (
        config: SleepingAgentLaunchConfig,
        session?: AgentProviderSessionMetadata,
        live?: string
      ) => {
        const args = {
          cols: 80,
          rows: 24,
          cwd: dir,
          worktreeId: `r1::${dir}`,
          launchAgent: agent,
          command: agent,
          launchConfig: config,
          launchToken: 't',
          ...(live ? { sessionId: live } : {}),
          env: { ...config.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 't' },
          ...(session ? { resumeProviderSession: session } : {})
        }
        return lane === 'window'
          ? startFromWindow(undefined, args)
          : runtime.parts.ptyHost.ptyController!.spawn!(args)
      }
      const dataOf = (id: string) => join(root(), provider, id, 'data')
      const recipe = { agentArgs: '--x', agentEnv: { XDG_CACHE_HOME: '~/cache' } }
      const session: AgentProviderSessionMetadata = {
        key: 'session_id',
        id: agent === 'opencode' || agent === 'opencode2' ? 'ses_1' : A
      }
      seed(provider)
      const accounts = getManagedDataAccountService()
      const system = await start(recipe)
      await accounts.select(provider, A)
      const first = await start(recipe)

      await accounts.select(provider, B)
      const resumed = await start(first.launchConfig!, session)
      expect.soft(started.at(-1)?.XDG_DATA_HOME).toBe(dataOf(A))
      expect.soft(started.at(-1)?.XDG_CACHE_HOME).toBe(`${join(dir, 'home')}/cache`)
      expect
        .soft(resumed.launchConfig?.agentEnv)
        .toEqual({ XDG_CACHE_HOME: '~/cache', ORCA_DATA_ACCOUNT_ID: A })
      const legacy = await start(recipe, session)
      expect(started.at(-1)?.XDG_DATA_HOME).toBe(dataOf(B))
      expect(legacy.launchConfig?.agentEnv).toEqual({ XDG_CACHE_HOME: '~/cache' })
      await start(system.launchConfig!, session)
      expect.soft(started.at(-1)?.XDG_DATA_HOME).toBe(started[0]?.XDG_DATA_HOME)
      expect.soft(system.launchConfig?.agentEnv.ORCA_DATA_ACCOUNT_ID).toBe('system')
      await accounts.remove(provider, A)
      const saved = { ...recipe, agentEnv: { ORCA_DATA_ACCOUNT_ID: A } }
      liveId = first.id
      expect((await start(saved, session, first.id)).isReattach).toBe(true)
      expect(started.every((env) => !('ORCA_DATA_ACCOUNT_ID' in env))).toBe(true)
      const refusal = (): Promise<unknown> =>
        start(saved, session).catch((error: Error) =>
          // Readers get only this text, inside a sentence of their own.
          findDataAccountRefusal(`Terminal konnte nicht starten: ${error.message}`)
        )
      expect(await refusal()).toEqual({ provider, reason: 'removed' })
      writeFileSync(join(root(), provider, 'accounts.json'), '{')
      expect(await refusal()).toEqual({ provider, reason: 'unreadable' })
      expect((await start(saved, session, first.id)).isReattach).toBe(true)
    }
  )
}
