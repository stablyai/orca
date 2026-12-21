import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAgentHookAdmission } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  AGENT_HOOK_NOTICE_CHANNEL,
  type AgentHookNotice
} from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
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
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { _internals as codexReconcile } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { applyHookSettings, hookServerSettings } from './agent-hook-host-settings'
import { startDesktopAgentHooks } from './managed-agent-hook-startup'
import { recordAgentHookOutcomes } from './agent-hook-outcomes'
import {
  bindFirstCliLaunch,
  firstLocalCliHookListener,
  noteAgentHookSettingsEdit,
  noteFirstLaunchInstall,
  resetFirstCliLaunchHookNoticeForTesting,
  type FirstCliLaunchStore
} from './first-cli-launch-hook-notice'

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
let broadcasts: [string, unknown][]
let ownerWindowOpen: boolean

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
    sendToPty: (ptyId, notice) => {
      if (ownerWindowOpen) {
        notices.push({ ptyId, notice })
      }
      return ownerWindowOpen
    },
    sendToWindows: (channel, payload) => broadcasts.push([channel, payload])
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
  broadcasts = []
  ownerWindowOpen = true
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
})

it('shows the notice once, to the pane owner, on the first local CLI hook', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  await Promise.all([
    postHookEvent(server, sessionStart(PANE)),
    postHookEvent(server, sessionStart(PANE))
  ])
  await vi.waitFor(() => expect(notices).toEqual([{ ptyId: 'pty-local', notice: { kind: 'on' } }]))
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('settled')
  await postHookEvent(server, sessionStart(PANE))
  expect(store.calls.writes).toBe(1)
  expect(notices).toHaveLength(1)
})

it('keeps the claim open when the pane owner window is gone at claim time', async () => {
  const store = profile(awaiting())
  await startServer(store.settings)
  ownerWindowOpen = false
  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() => expect(store.calls.writes).toBe(1))
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('awaiting_launch')
  ownerWindowOpen = true
  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() => expect(notices).toHaveLength(1))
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
  expect([notices, broadcasts]).toEqual([[], []])
  await postHookEvent(server, sessionStart(PANE))
  await vi.waitFor(() => expect(notices).toHaveLength(1))
  expect(broadcasts).toEqual([])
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
  const store = profile(chat)
  const sent: AgentHookNotice[] = []
  for (const codex of [
    { state: 'partial', managedHooksPresent: true },
    { state: 'skipped', skipReason: 'cli_presence_unknown' }
  ] as const) {
    store.settings = chat
    const finish = noteAgentHookSettingsEdit(store, chat, {
      ...chat,
      agentDefaultSurface: 'terminal'
    })
    store.settings = { ...chat, agentDefaultSurface: 'terminal' }
    const statuses: AgentHookInstallStatus[] = [
      installed,
      { ...installed, agent: 'codex', ...codex }
    ]
    expect(await finish(statuses, (notice) => sent.push(notice) > 0)).toBe(false)
  }
  expect(sent).toEqual([])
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
  expect(await finish([installed], (notice) => sent.push(notice) > 0)).toBe(false)
  expect(sent).toEqual([])
  expect(readAgentHookAdmission(store.settings)?.phase).toBe('awaiting_launch')
  vi.restoreAllMocks()
})

it('shows a startup install failure once per agent while the first hook is awaited', async () => {
  profile(awaiting())
  const failed: AgentHookInstallStatus = {
    agent: 'claude',
    state: 'error',
    configPath: '/qa/.claude/settings.json',
    managedHooksPresent: false,
    detail: 'Could not parse settings.json'
  }
  recordAgentHookOutcomes([failed], false)
  noteFirstLaunchInstall([failed])
  noteFirstLaunchInstall([failed])
  expect(broadcasts).toEqual([[AGENT_HOOK_NOTICE_CHANNEL, { kind: 'failed', status: failed }]])
})

it('shows a Codex-only startup install failure while the first hook is awaited', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orca-first-launch-codex-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CODEX_HOME', '')
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'hooks.json'), '{ not json')
  vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(home, 'bin', 'codex'))
  vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue(hashes.CODEX_ANSWER_AWAITED)
  const store = profile({
    ...awaiting(),
    agentHookAdmission: { version: 3, phase: 'awaiting_launch', selectedHookIds: ['codex'] }
  })
  try {
    startDesktopAgentHooks({
      store: { ...store, profileBornThisLoad: false },
      providerMaintenanceReady: Promise.resolve(),
      isPackaged: false,
      installManagedHooks: false,
      isQuitting: () => false,
      resolveCodexAccountHomes: () => [],
      resolveCodexLaunchHome: () => null
    })
    await codexReconcile.settledForTesting()
    await vi.waitFor(() =>
      expect(broadcasts).toContainEqual([
        AGENT_HOOK_NOTICE_CHANNEL,
        { kind: 'failed', status: expect.objectContaining({ agent: 'codex', state: 'error' }) }
      ])
    )
  } finally {
    codexReconcile.resetForTesting()
    hashes._internals.resetForTesting()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  }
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
