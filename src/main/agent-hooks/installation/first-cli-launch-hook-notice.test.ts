import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAgentHookAdmission } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { paneKeyPtyId, ptyPaneKey, rememberPaneKeyForPty } from '../../ipc/pty/pane/key-state'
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
  acknowledgeFirstCliLaunch,
  bindFirstCliLaunch,
  firstLocalCliHookListener,
  noteAgentHookSettingsEdit,
  resetFirstCliLaunchHookNoticeForTesting,
  type FirstCliLaunchStore
} from './first-cli-launch-hook-notice'
import { skippedStatus } from './managed-agent-hook-status-report'

class FixtureServer extends AgentHookServer {
  constructor() {
    super()
    this._setOpenCodeBinderDepsForTests({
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
function profile(settings: Settings, autoAck = true) {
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
    sendToPty: (ptyId, notice) => {
      expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
      notices.push({ ptyId, notice })
      if (autoAck && notice.kind === 'on') {
        acknowledgeFirstCliLaunch(notice.noticeId)
      }
    }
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
  vi.useRealTimers()
  server?.stop()
  wslLocalPtyPresence.noteExited('pty-wsl')
  paneKeyPtyId.clear()
  ptyPaneKey.clear()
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
      { ptyId: 'pty-local', notice: { kind: 'on', noticeId: expect.any(String) } }
    ])
  )
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
  await postHookEvent(server, sessionStart(PANE))
  expect(store.calls.writes).toBe(2)
  expect(notices).toHaveLength(1)
})

function receipt(index: number): string {
  const notice = notices[index]?.notice
  if (notice?.kind !== 'on' || !notice.noticeId) {
    throw new Error('Expected a first-launch receipt')
  }
  return notice.noticeId
}

it('commits settlement before sending and retires the claim only on the matching receipt', async () => {
  const store = profile(awaiting(), false)
  server = new FixtureServer()
  vi.useFakeTimers()
  firstLocalCliHookListener(store.settings)?.(PANE)
  expect(notices).toEqual([])
  await vi.advanceTimersByTimeAsync(0)
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
  expect(firstLocalCliHookListener(store.settings)).toBeDefined()
  acknowledgeFirstCliLaunch(receipt(0))
  await vi.advanceTimersByTimeAsync(5000)
  expect(firstLocalCliHookListener(store.settings)).toBeUndefined()
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
  expect(notices).toHaveLength(1)
})

it('retries after an owner reload and ignores the old receipt on a persisted pending claim', async () => {
  const store = profile(awaiting(), false)
  server = new FixtureServer()
  vi.useFakeTimers()
  firstLocalCliHookListener(store.settings)?.(PANE)
  await vi.advanceTimersByTimeAsync(0)
  const saved: Settings = JSON.parse(JSON.stringify(store.settings))
  await vi.advanceTimersByTimeAsync(5000)
  expect(firstLocalCliHookListener(saved)).toBeDefined()
  firstLocalCliHookListener(saved)?.(PANE)
  await vi.advanceTimersByTimeAsync(0)
  acknowledgeFirstCliLaunch(receipt(0))
  await vi.advanceTimersByTimeAsync(0)
  expect(firstLocalCliHookListener(store.settings)).toBeDefined()
  acknowledgeFirstCliLaunch(receipt(1))
  await vi.advanceTimersByTimeAsync(5000)
  expect(firstLocalCliHookListener(store.settings)).toBeUndefined()
  expect(notices).toHaveLength(2)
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
      { ptyId: 'pty-local', notice: { kind: 'on', noticeId: expect.any(String) } }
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
  const send = (notice: AgentHookNotice) => {
    sent.push(notice)
    if (notice.kind === 'on') {
      acknowledgeFirstCliLaunch(notice.noticeId)
    }
  }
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
  expect(sent).toEqual([{ kind: 'on', noticeId: expect.any(String) }])
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
})

it('reports failed installs only for a switch to CLI or hooks turned on', async () => {
  const cli: Settings = { ...awaiting(), agentDefaultSurface: 'terminal' }
  const store = profile(cli)
  const installed: AgentHookInstallStatus = {
    agent: 'claude',
    state: 'installed',
    configPath: '/qa/.claude/settings.json',
    managedHooksPresent: true,
    detail: null
  }
  const broken: AgentHookInstallStatus = {
    ...installed,
    state: 'error',
    configPath: '/qa/.claude/broken.json',
    managedHooksPresent: false,
    failureKind: 'parse'
  }
  const sent: AgentHookNotice[] = []
  const send = (notice: AgentHookNotice) => sent.push(notice) > 0
  const failed: AgentHookNotice = { kind: 'failed', statuses: [broken] }
  const chat: Settings = { ...cli, agentDefaultSurface: 'chat' }
  const off = { ...chat, agentStatusHooksEnabled: false }
  store.settings = { ...chat, nativeChatProviders: { claude: false } }
  await noteAgentHookSettingsEdit(store, off, store.settings, false)([broken], send)
  expect(sent).toEqual([])

  store.settings = chat
  await noteAgentHookSettingsEdit(store, off, chat, true)([installed, broken], send)
  expect(sent).toEqual([failed])

  store.settings = cli
  await noteAgentHookSettingsEdit(store, chat, cli)([installed, broken], send)
  await noteAgentHookSettingsEdit(store, cli, cli)([broken], send)
  expect(sent).toEqual([failed, failed])
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('awaiting_launch')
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
  expect(await finish([installed], (notice) => sent.push(notice))).toBe(false)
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
      { ptyId: 'pty-local', notice: { kind: 'on', noticeId: expect.any(String) } }
    ])
  )
  vi.useRealTimers()
  vi.restoreAllMocks()
})
