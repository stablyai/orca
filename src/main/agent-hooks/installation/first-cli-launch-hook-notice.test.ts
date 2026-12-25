import { commitRuntimePtySpawn } from '../../ipc/pty/runtime/spawn-commit'
import { createRuntimePtySpawnState } from '../../ipc/pty/runtime/spawn-state'
import { makeRuntimePtySpawnTestDeps } from '../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
import { clearProviderPtyState } from '../../ipc/pty/provider/state-cleanup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAgentHookAdmission } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import {
  paneKeyPtyId,
  ptyPaneKey,
  reattachedPtys,
  rememberPaneKeyForPty
} from '../../pty/pane/key-state'
import { AgentHookServer } from '../server/agent-hook-server'
import {
  buildBody,
  FRESH_PANE,
  GOOD_PANE,
  PANE,
  postHookEvent
} from '../server/testing/server.test-fixtures'
import { wslLocalPtyPresence } from '../wsl-relay/wsl-local-pty-presence'
import { applyHookSettings, hookServerSettings } from './agent-hook-host-settings'
import {
  bindFirstCliLaunch,
  firstLocalCliHookListener,
  noteAgentHookSettingsEdit,
  resetFirstCliLaunchHookNoticeForTesting,
  type FirstCliLaunchStore
} from './first-cli-launch-hook-notice'
import { loadAgentHookEdit } from './agent-hook-birth-proof'
import { agentHookTransition } from './agent-hook-settings-transition'
import { skippedStatus } from './managed-agent-hook-status-report'

class FixtureServer extends AgentHookServer {
  constructor() {
    super()
    this.openCodeSessionBinding.setDepsForTests({
      dbPath: () => ':memory:',
      listSessions: async () => [],
      listPanes: () => [],
      sweep: async () => []
    })
  }
}

type Settings = Partial<GlobalSettings>
let server: FixtureServer
let notices: { ptyId: string; notice: AgentHookNotice }[]

/** The profile as main sees it: writes judged against the current record; listeners re-apply hook settings. */
function profile(settings: Settings) {
  const calls = { reads: 0, writes: 0 }
  const store = {
    settings,
    calls,
    getSettings: () => {
      calls.reads += 1
      return store.settings
    },
    updateSettingsAndFlush: async (_updates, options) => {
      calls.writes += 1
      await Promise.resolve()
      if (options.shouldUpdate(store.settings)) {
        store.settings = { ...store.settings, ...options.deriveUpdates(store.settings) }
        applyHookSettings(server, store.settings)
      }
    }
  } satisfies FirstCliLaunchStore & { settings: Settings; calls: typeof calls }
  bindFirstCliLaunch({
    store,
    sendToPty: (ptyId, notice) => notices.push({ ptyId, notice })
  })
  return store
}

const awaiting = (): Settings => ({
  agentStatusHooksEnabled: true,
  agentHookAdmission: { version: 3, phase: 'awaiting_launch', selectedHookIds: ['claude'] }
})
const sessionStart = (paneKey: string) =>
  buildBody({ hook_event_name: 'SessionStart', session_id: 's1', source: 'startup' }, { paneKey })

async function startServer(settings: Settings): Promise<void> {
  server = new FixtureServer()
  await server.start(hookServerSettings(settings, () => null))
}

beforeEach(() => {
  notices = []
  resetFirstCliLaunchHookNoticeForTesting()
  rememberPaneKeyForPty('pty-local', PANE)
  rememberPaneKeyForPty('pty-wsl', GOOD_PANE)
  wslLocalPtyPresence.noteLive('pty-wsl', 'Ubuntu')
})

afterEach(() => {
  server?.stop()
  wslLocalPtyPresence.noteExited('pty-wsl')
  paneKeyPtyId.clear()
  ptyPaneKey.clear()
  reattachedPtys.clear()
})

it('shows the notice once, to the pane owner, on the first local CLI hook', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  await Promise.all([
    postHookEvent(server, sessionStart(PANE)),
    postHookEvent(server, sessionStart(PANE))
  ])
  await vi.waitFor(() =>
    expect(notices).toEqual([
      { ptyId: 'pty-local', notice: { kind: 'on', source: 'first_launch', agent: 'claude' } }
    ])
  )
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
  await postHookEvent(server, sessionStart(PANE))
  expect(store.calls.writes).toBe(1)
  expect(notices).toHaveLength(1)
})

it('keeps the first launch notice for the owner when a teammate launches a CLI first', async () => {
  const store = profile(awaiting())
  rememberPaneKeyForPty('person:folder%3Af:b:a@@serve-1', FRESH_PANE)
  await startServer(store.settings)
  firstLocalCliHookListener(store.settings)?.(FRESH_PANE)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('awaiting_launch')
  expect(notices).toEqual([])

  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() =>
    expect(notices).toEqual([
      { ptyId: 'pty-local', notice: { kind: 'on', source: 'first_launch', agent: 'claude' } }
    ])
  )
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
})

it('shows nothing for a remote host or its panes, WSL guest or chat hooks, only a local CLI pane', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  // An SSH or paired host relays its panes' live status; even a pane key with a local PTY stays silent.
  server.beginRemoteRelaySession('ssh-host')
  server.ingestRemote(
    { paneKey: PANE, source: 'claude', payload: { agentType: 'claude', state: 'working' } },
    'ssh-host'
  )
  expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
  await postHookEvent(server, sessionStart(GOOD_PANE))
  // A chat session's pane key has no local terminal behind it.
  await postHookEvent(server, sessionStart(FRESH_PANE))
  expect(store.calls.writes).toBe(0)
  expect(notices).toEqual([])
  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() => expect(notices).toHaveLength(1))
})

it('stays armed through a hook that applies no status row', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  await postHookEvent(server, buildBody({ hook_event_name: 'NotAHookEvent' }, { paneKey: PANE }))
  expect(store.calls.writes).toBe(0)
  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() => expect(notices).toHaveLength(1))
})

it('shows the Chat to CLI notice only when every targeted agent installed', async () => {
  const chat: Settings = {
    ...awaiting(),
    agentHookAdmission: {
      version: 3,
      phase: 'awaiting_launch',
      selectedHookIds: ['claude', 'codex']
    },
    agentDefaultSurface: 'chat'
  }
  const installed: AgentHookInstallStatus = {
    agent: 'claude',
    state: 'installed',
    configPath: '/qa/.claude/settings.json',
    managedHooksPresent: true,
    detail: null
  }
  const cli: Settings = { ...chat, agentDefaultSurface: 'terminal', disabledTuiAgents: ['kimi'] }
  const store = profile(cli)
  server = new FixtureServer()
  const sent: AgentHookNotice[] = []
  const send = (notice: AgentHookNotice) => notice.kind === 'on' && sent.push(notice)
  const finish = noteAgentHookSettingsEdit(store, chat, cli)
  const missing = skippedStatus('codex', 'cli_not_found', 'CLI not found')
  const partial: AgentHookInstallStatus = { ...installed, agent: 'codex', state: 'partial' }
  const unknown = skippedStatus('codex', 'cli_presence_unknown', 'Unknown')
  expect(await finish([installed, partial], send)).toBe(false)
  expect(await finish([installed, unknown], send)).toBe(false)
  expect(await finish([missing], send)).toBe(false)
  expect(sent).toEqual([])
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('awaiting_launch')

  const disabled = skippedStatus('kimi', 'agent_disabled', 'Disabled')
  const results = [installed, missing, disabled]
  expect(await finish(results, send)).toBe(true)
  expect(await finish(results, send)).toBe(false)
  expect(sent).toEqual([{ kind: 'on', source: 'switched_to_terminal' }])
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
})

it('reports failed installs only for agents switched to CLI or hooks turned on', async () => {
  const cli: Settings = {
    ...awaiting(),
    agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
    agentDefaultSurface: 'terminal'
  }
  const store = profile(cli)
  const installed: AgentHookInstallStatus = {
    agent: 'kimi',
    state: 'installed',
    configPath: '/qa/.kimi-code/config.toml',
    managedHooksPresent: true,
    detail: null
  }
  const broken: AgentHookInstallStatus = {
    agent: 'claude',
    state: 'error',
    configPath: '/qa/.claude/settings.json',
    managedHooksPresent: false,
    failureKind: 'parse',
    detail: 'Could not parse'
  }
  const optOut: AgentHookInstallStatus = {
    ...broken,
    agent: 'grok',
    state: 'not_installed',
    failureKind: undefined
  }
  const chat: Settings = { ...cli, agentDefaultSurface: 'chat' }
  const claudeCli: Settings = { ...chat, nativeChatProviders: { claude: false } }
  const off: Settings = { ...chat, agentStatusHooksEnabled: false }
  const report = async (before: Settings, after: Settings, explicit = false, now = after) => {
    const sent: AgentHookNotice[] = []
    const finish = noteAgentHookSettingsEdit(store, before, after, explicit)
    store.settings = now
    await finish([installed, broken, optOut], (notice) => sent.push(notice))
    return sent.flatMap((notice) => (notice.kind === 'settled' ? [notice.failed] : []))
  }

  expect(await report(off, chat, true)).toEqual([[broken, optOut]])
  expect(await report(chat, cli)).toEqual([[broken]])
  expect(await report(chat, claudeCli)).toEqual([[broken]])
  expect(await report(cli, cli)).toEqual([])
  expect(await report(chat, claudeCli, false, chat)).toEqual([])
  expect(await report(off, chat, true, off)).toEqual([[]])
})

it('reports failed removals once when the main switch goes off, only for a new profile', async () => {
  const on: Settings = {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled' }
  }
  const off: Settings = { ...on, agentStatusHooksEnabled: false }
  const store = profile(off)
  const status = (agent: 'claude' | 'codex' | 'kimi', state: AgentHookInstallStatus['state']) => ({
    agent,
    state,
    configPath: `/qa/${agent}.json`,
    managedHooksPresent: state === 'installed',
    detail: null
  })
  const broken = status('claude', 'error')
  const leftover = status('codex', 'installed')
  const sent: AgentHookNotice[] = []
  const finish = noteAgentHookSettingsEdit(store, on, off)
  await finish([broken, leftover, status('kimi', 'not_installed')], (notice) => sent.push(notice))
  expect(sent).toEqual([
    {
      kind: 'settled',
      agents: ['claude', 'codex', 'kimi'],
      failed: [broken, leftover],
      enabled: false,
      origin: 'master'
    }
  ])

  // A profile without a version 3 record never gets a result to report.
  const edit = { agentStatusHooksEnabled: false }
  const existing = { getSettings: (): Settings => ({ agentStatusHooksEnabled: true }) }
  expect(loadAgentHookEdit(store, edit, null)).not.toBeNull()
  expect(loadAgentHookEdit(existing, edit, null)).toBeNull()
})

it('shows no Chat to CLI notice and stays armed when its settle write fails', async () => {
  const cli: Settings = { ...awaiting(), agentDefaultSurface: 'terminal' }
  const store = profile(cli)
  store.updateSettingsAndFlush = async () => {
    throw new Error('ENOSPC')
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const finish = noteAgentHookSettingsEdit(store, { ...cli, agentDefaultSurface: 'chat' }, cli)
  const installed: AgentHookInstallStatus = {
    agent: 'claude',
    state: 'installed',
    configPath: '/qa/.claude/settings.json',
    managedHooksPresent: true,
    detail: null
  }
  const sent: AgentHookNotice[] = []
  const send = (notice: AgentHookNotice) => notice.kind === 'on' && sent.push(notice)
  expect(await finish([installed], send)).toBe(false)
  expect(sent).toEqual([])
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('awaiting_launch')
  vi.restoreAllMocks()
})

it('does not show it again after a restart once settled', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() => expect(notices).toHaveLength(1))
  server.stop()
  resetFirstCliLaunchHookNoticeForTesting()
  const restarted = profile(JSON.parse(JSON.stringify(store.settings)))
  await startServer(restarted.settings)
  await postHookEvent(server, sessionStart(PANE))
  expect(restarted.calls).toEqual({ reads: 0, writes: 0 })
  expect(notices).toHaveLength(1)
})

it('gives existing and already-shown profiles no listener, so their hooks never touch the profile', async () => {
  const settled: Settings = {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
  }
  expect(firstLocalCliHookListener(settled)).toBeUndefined()
  expect(firstLocalCliHookListener({ agentStatusHooksEnabled: true })).toBeUndefined()
  const store = profile(settled)
  await startServer(store.settings)
  await postHookEvent(server, sessionStart(PANE))
  expect(store.calls).toEqual({ reads: 0, writes: 0 })
  expect(notices).toEqual([])
})

it('backs off a failing first launch save instead of retrying it on every hook', async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const store = profile(awaiting())
  const write = store.updateSettingsAndFlush
  let failing = true
  store.updateSettingsAndFlush = async (updates, options) => {
    if (failing) {
      store.calls.writes += 1
      throw new Error('ENOSPC')
    }
    return write(updates, options)
  }
  await startServer(store.settings)
  const hook = firstLocalCliHookListener(store.settings)!
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  for (let event = 0; event < 100; event += 1) {
    hook(PANE)
    await flush()
    vi.advanceTimersByTime(1000)
  }
  // Attempts at 0, 1, 3, 7, 15, 31 and 63 seconds.
  expect(store.calls.writes).toBe(7)
  expect(notices).toEqual([])

  failing = false
  vi.advanceTimersByTime(5 * 60_000)
  hook(PANE)
  await vi.waitFor(() =>
    expect(notices).toEqual([
      { ptyId: 'pty-local', notice: { kind: 'on', source: 'first_launch' } }
    ])
  )
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps a fresh terminal eligible through reattachment but excludes restored terminals', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  const publish = async (paneKey: string, isReattach: boolean) => {
    const state = createRuntimePtySpawnState(makeRuntimePtySpawnTestDeps(), { cols: 80, rows: 24 })
    state.result = { id: 'local-run', isReattach }
    state.env = { ORCA_PANE_KEY: paneKey }
    await commitRuntimePtySpawn(state)
    if (isReattach) {
      firstLocalCliHookListener(store.settings)?.(paneKey)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }
  try {
    await publish(PANE, false)
    await publish(FRESH_PANE, true)
    expect(notices).toEqual([
      { ptyId: 'local-run', notice: { kind: 'on', source: 'first_launch' } }
    ])
    clearProviderPtyState('local-run', { exitProven: true })
    store.settings = awaiting()
    await publish(PANE, true)
    expect(store.calls.writes).toBe(1)
  } finally {
    clearProviderPtyState('local-run', { exitProven: true })
  }
})

it.each(['terminal', 'chat'] as const)(
  'shows one card across global switches after %s setup',
  async (agentDefaultSurface) => {
    const store = profile(
      agentDefaultSurface === 'chat'
        ? {
            agentDefaultSurface,
            agentStatusHooksEnabled: false,
            agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
          }
        : { ...awaiting(), agentDefaultSurface }
    )
    await startServer(store.settings)
    if (agentDefaultSurface === 'terminal') {
      await postHookEvent(server, sessionStart(PANE))
      await vi.waitFor(() => expect(notices).toHaveLength(1))
    }
    for (const surface of ['chat', 'terminal', 'chat', 'terminal'] as const) {
      const before = store.settings
      const edit = { agentDefaultSurface: surface }
      const { patch } = agentHookTransition({ ...getDefaultSettings('/qa'), ...before }, edit)
      store.settings = { ...before, ...edit, ...patch }
      await noteAgentHookSettingsEdit(
        store,
        before,
        store.settings
      )(
        surface === 'terminal'
          ? [
              {
                agent: 'claude',
                state: 'installed',
                configPath: '/qa',
                managedHooksPresent: true,
                detail: null
              }
            ]
          : [],
        (notice) => {
          if (notice.kind === 'on') {
            notices.push({ ptyId: 'settings', notice })
          }
        }
      )
    }
    expect(notices).toHaveLength(1)
  }
)
