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
import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import type { DaemonLaunchNoteChange } from '../../../daemon/protocol/daemon-launch-note-protocol'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { hookStatusResumeCommand } from '../../../runtime/terminal/stop/hook-status-resume-records'
import { captureWorktreeSleepResumeRecords } from '../../../runtime/terminal/stop/worktree-sleep-resume-records'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord,
  AgentProviderSessionMetadata
} from '#shared/agent-session/lifecycle/agent-session-resume'

type Handler = (event: unknown, args: unknown) => Promise<PtySpawnResult>
let liveId: string | undefined
let liveIncarnation: string | undefined
let nextSpawnPatch: Partial<PtySpawnResult> | undefined
let dir: string
let store: Store
let started: Record<string, string>[]
let launchNotes: { id: string; change: DaemonLaunchNoteChange }[]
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
  launchNotes = []
  liveId = undefined
  liveIncarnation = undefined
  nextSpawnPatch = undefined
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
      if (options.attachOnly && options.sessionId !== liveId) {
        throw new SessionNotFoundError(options.sessionId ?? '')
      }
      started.push({ ...options.env })
      const patch = nextSpawnPatch
      nextSpawnPatch = undefined
      if (options.sessionId === liveId) {
        return {
          id: options.sessionId!,
          incarnationId: liveIncarnation ?? `inc-${started.length}`,
          isReattach: true,
          ...patch
        }
      }
      return {
        id: options.sessionId!,
        incarnationId: `inc-${started.length}`,
        ...patch
      }
    },
    supportsAgentSessionClaims: async () => true,
    probePtyLiveness: async (id: string) => id === liveId,
    listProcesses: async () => [],
    hasPty: (id: string) => id === liveId,
    setLaunchNote: (id: string, change: DaemonLaunchNoteChange) => {
      launchNotes.push({ id, change })
    },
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
  agentHookServer.stop()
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

function setupSleptPaneForRuntimeWake(worktreeId: string, config: SleepingAgentLaunchConfig) {
  const tabId = 'tab-wake-1'
  const leafId = '11111111-1111-4111-8111-111111111111'
  const paneKey = makePaneKey(tabId, leafId)
  const session: AgentProviderSessionMetadata = { key: 'session_id', id: 'ses_wake_1' }
  const saved: SleepingAgentSessionRecord = {
    paneKey,
    tabId,
    worktreeId,
    agent: 'opencode',
    providerSession: session,
    prompt: 'Earlier prompt',
    state: 'done',
    origin: 'worktree-sleep',
    capturedAt: 1,
    updatedAt: 1,
    launchConfig: config
  }
  store.parts.sessionSnapshots.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    activeWorktreeId: worktreeId,
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: tabId,
          ptyId: null,
          worktreeId,
          title: 'OpenCode',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          launchAgent: 'opencode'
        }
      ]
    },
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
    },
    sleepingAgentSessionsByPaneKey: { [paneKey]: saved }
  })
  return { tabId, leafId, paneKey, session, saved }
}

it('records runtime launch authority before replaying a slept pane so settings survive the next sleep and retire when ended', async () => {
  seed('opencode')
  const worktreeId = `r1::${dir}`
  const fullSettings: SleepingAgentLaunchConfig = {
    agentCommand: 'custom-opencode',
    agentArgs: '--model test-model',
    agentEnv: { RAV_NOTE: 'kept', ORCA_DATA_ACCOUNT_ID: A }
  }
  const { tabId, leafId, paneKey, session } = setupSleptPaneForRuntimeWake(worktreeId, fullSettings)
  const first = await runtime.parts.ptyHost.ptyController!.spawn!({
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId,
    tabId,
    leafId,
    persistHostSessionBinding: true,
    launchAgent: 'opencode',
    command: 'custom-opencode',
    launchConfig: fullSettings,
    launchToken: 'tok-1',
    env: { ...fullSettings.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 'tok-1' },
    resumeProviderSession: session
  })
  agentHookServer.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => true,
    isPlaced: () => true
  })
  agentHookServer.ingestRemote(
    {
      paneKey,
      tabId,
      worktreeId,
      source: 'opencode',
      launchToken: 'tok-1',
      providerSession: session,
      payload: { agentType: 'opencode', state: 'done', prompt: 'Earlier prompt' }
    },
    null
  )
  expect(agentHookServer.settleTerminalPaneSleep(paneKey, first.id, first.incarnationId)).toBe(true)
  await runtime.parts.exits.onPtyExit(first.id, 0, first.incarnationId, { hostExitConfirmed: true })

  const replayedStatements: (SleepingAgentLaunchConfig | null | undefined)[] = []
  agentHookServer.setListener((row) => {
    if (row.paneKey === paneKey && row.isReplay && !row.paneSleep) {
      replayedStatements.push(
        runtime.parts.launches.getLaunchStatementForPaneKey(paneKey, {
          agentType: row.payload.agentType,
          launchToken: row.launchToken,
          providerSession: row.providerSession
        })
      )
    }
  })
  try {
    const woken = await runtime.parts.ptyHost.ptyController!.spawn!({
      cols: 80,
      rows: 24,
      cwd: dir,
      worktreeId,
      tabId,
      leafId,
      sessionId: first.id,
      isNewSession: true,
      persistHostSessionBinding: true,
      launchAgent: 'opencode',
      command: 'custom-opencode',
      launchConfig: fullSettings,
      launchToken: 'tok-2',
      env: { ...fullSettings.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 'tok-2' },
      resumeProviderSession: session
    })

    expect(replayedStatements).toEqual([fullSettings])
    const currentSession = store.getWorkspaceSession()
    const checkpoint = hookStatusResumeCommand({
      status: {
        paneKey,
        agentType: 'opencode',
        providerSession: session,
        prompt: 'Earlier prompt',
        state: 'done',
        updatedAt: 2
      },
      session: currentSession,
      worktreeId,
      launchConfigOf: () => replayedStatements[0]
    })
    const checkpointed =
      checkpoint?.type === 'sleep'
        ? checkpoint.records[0]
        : currentSession.sleepingAgentSessionsByPaneKey?.[paneKey]
    expect(checkpointed?.launchConfig).toEqual(fullSettings)
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...currentSession,
      sleepingAgentSessionsByPaneKey: { [paneKey]: checkpointed! }
    })

    const nextSleep = await captureWorktreeSleepResumeRecords({
      worktreeId,
      paneKeysByPtyId: new Map([[woken.id, [paneKey]]]),
      launchByPtyId: new Map([[woken.id, runtime.parts.records.ptysById.get(woken.id)]]),
      readRowsForPane: (key) => agentHookServer.getStatusSnapshotForPane(key),
      readSavedRecord: async (key) =>
        store.getWorkspaceSession().sleepingAgentSessionsByPaneKey?.[key],
      checkAgentPresence: null,
      capturedAt: 2
    })
    expect(nextSleep.get(woken.id)?.records[0]?.launchConfig).toEqual(fullSettings)

    // Once that launch ends, an agent typed by hand in the same pane gets no old settings.
    runtime.parts.orchestration.retirePtyAgentLaunchAuthority(woken.id, true)
    expect(
      runtime.parts.launches.getLaunchStatementForPaneKey(paneKey, {
        agentType: 'opencode',
        providerSession: { key: 'session_id', id: 'ses_manual' }
      })
    ).toBeNull()
    expect(
      runtime.parts.launches.getLaunchStatementForPaneKey(paneKey, {
        agentType: 'opencode',
        providerSession: session
      })
    ).toBeNull()
  } finally {
    agentHookServer.setListener(null)
  }
})

it('holds no launch authority for a refused runtime resume', async () => {
  seed('opencode')
  const worktreeId = `r1::${dir}`
  const settings: SleepingAgentLaunchConfig = {
    agentCommand: 'custom-opencode',
    agentArgs: '--model refused',
    agentEnv: { RAV_NOTE: 'refused', ORCA_DATA_ACCOUNT_ID: A }
  }
  const { tabId, leafId, paneKey, session } = setupSleptPaneForRuntimeWake(worktreeId, settings)
  vi.spyOn(runtime.parts.host, 'openAgentSessionRecordStore').mockRejectedValue(
    new Error('records unreadable')
  )
  const spawned = await runtime.parts.ptyHost.ptyController!.spawn!({
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId,
    tabId,
    leafId,
    persistHostSessionBinding: true,
    resumeOrigin: 'saved',
    launchAgent: 'opencode',
    command: 'custom-opencode',
    launchConfig: settings,
    launchToken: 'tok-refused',
    env: { ...settings.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 'tok-refused' },
    resumeProviderSession: session
  })
  const pty = runtime.parts.records.ptysById.get(spawned.id)
  expect(spawned.agentResumeRefused).toBe('unverifiable')
  expect(pty?.launchToken).toBeNull()
  expect(pty?.launchEvidence).toBeUndefined()
  expect(
    runtime.parts.launches.getLaunchStatementForPaneKey(paneKey, {
      agentType: 'opencode',
      providerSession: session
    })
  ).toBeUndefined()
})

it('holds nothing new on a reattached or adopted runtime start', async () => {
  seed('opencode')
  const worktreeId = `r1::${dir}`
  const oldSettings: SleepingAgentLaunchConfig = {
    agentArgs: '--model old',
    agentEnv: { RAV_NOTE: 'old', ORCA_DATA_ACCOUNT_ID: A }
  }
  const newSettings: SleepingAgentLaunchConfig = {
    agentArgs: '--model new',
    agentEnv: { RAV_NOTE: 'new', ORCA_DATA_ACCOUNT_ID: A }
  }
  const { tabId, leafId, session } = setupSleptPaneForRuntimeWake(worktreeId, oldSettings)
  const first = await runtime.parts.ptyHost.ptyController!.spawn!({
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId,
    tabId,
    leafId,
    persistHostSessionBinding: true
  })
  expect(runtime.parts.records.ptysById.get(first.id)?.launchToken).toBeNull()

  liveId = first.id
  liveIncarnation = first.incarnationId
  await runtime.parts.ptyHost.ptyController!.spawn!({
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId,
    tabId,
    leafId,
    sessionId: first.id,
    persistHostSessionBinding: true,
    launchAgent: 'opencode',
    command: 'opencode',
    launchConfig: newSettings,
    launchToken: 'tok-reattach',
    env: { ...newSettings.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 'tok-reattach' },
    resumeProviderSession: session
  })
  expect(runtime.parts.records.ptysById.get(first.id)?.launchToken).toBeNull()
  expect(runtime.parts.records.ptysById.get(first.id)?.launchEvidence?.kind).not.toBe('held')

  // Adopted agent session: clear the pane's prior binding so the spawn reaches provider adoption.
  liveId = undefined
  liveIncarnation = undefined
  const currentSession = store.getWorkspaceSession()
  store.parts.sessionSnapshots.setWorkspaceSession({
    ...currentSession,
    terminalLayoutsByTabId: {
      ...currentSession.terminalLayoutsByTabId,
      [tabId]: {
        ...currentSession.terminalLayoutsByTabId[tabId]!,
        ptyIdsByLeafId: {}
      }
    }
  })
  nextSpawnPatch = {
    id: first.id,
    incarnationId: first.incarnationId,
    agentSessionEnsure: {
      disposition: 'adopted',
      owner: {
        claim: {
          digestVersion: 1,
          keyId: 'key-1',
          identityDigest: 'id-digest',
          worktreeScopeDigest: 'wt-digest',
          agent: 'opencode'
        },
        generation: 'gen-1',
        phase: 'live',
        ptyId: first.id,
        surface: { worktreeId, tabId, leafId, terminalHandle: 'term_adopted' }
      }
    }
  }
  await runtime.parts.ptyHost.ptyController!.spawn!({
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId,
    tabId,
    leafId,
    sessionId: first.id,
    persistHostSessionBinding: true,
    launchAgent: 'opencode',
    command: 'opencode',
    launchConfig: newSettings,
    launchToken: 'tok-adopted',
    env: { ...newSettings.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 'tok-adopted' },
    resumeProviderSession: session
  })
  expect(runtime.parts.records.ptysById.get(first.id)?.launchToken).toBeNull()
  expect(runtime.parts.records.ptysById.get(first.id)?.launchEvidence?.kind).not.toBe('held')
})

it('arms one daemon launch note for a configured main or window start and none for a refused start', async () => {
  const reopen = workerReopen()
  await reopen('note-count')
  expect(launchNotes).toHaveLength(1)
  expect(launchNotes[0]?.change).toMatchObject({
    arm: { launchConfig: { agentArgs: '', agentEnv: { ORCA_DATA_ACCOUNT_ID: A } } }
  })

  launchNotes = []
  seed('opencode')
  const worktreeId = `r1::${dir}`
  const windowConfig: SleepingAgentLaunchConfig = {
    agentCommand: 'custom-opencode',
    agentArgs: '--model window',
    agentEnv: { RAV_NOTE: 'win', ORCA_DATA_ACCOUNT_ID: A }
  }
  const { tabId, leafId, session } = setupSleptPaneForRuntimeWake(worktreeId, windowConfig)
  await startFromWindow(undefined, {
    cols: 80,
    rows: 24,
    cwd: dir,
    worktreeId,
    tabId,
    leafId,
    launchAgent: 'opencode',
    command: 'custom-opencode',
    launchConfig: windowConfig,
    launchToken: 'tok-window',
    env: { ...windowConfig.agentEnv, ORCA_AGENT_LAUNCH_TOKEN: 'tok-window' }
  })
  expect(launchNotes).toHaveLength(1)
  expect(launchNotes[0]?.change).toEqual({
    arm: { launchToken: 'tok-window', launchConfig: windowConfig }
  })

  launchNotes = []
  vi.spyOn(runtime.parts.host, 'openAgentSessionRecordStore').mockRejectedValue(
    new Error('records unreadable')
  )
  const refused = await runtime.parts.launches.createTerminal(worktreeId, {
    resumeOrigin: 'saved',
    launchAgent: 'opencode',
    command: 'custom-opencode',
    launchConfig: windowConfig,
    env: windowConfig.agentEnv,
    resumeProviderSession: session
  })
  expect(refused.agentResumeRefused).toBe('unverifiable')
  expect(launchNotes).toHaveLength(0)
})
