// An agent in a teammate's own terminal in a shared agent's Home reports to their devices alone: the
// owner's window hears none of it, pushed live or pulled on load, and the owner's own agents still
// reach it. Through the real runtime, hook server, window relay and IPC handlers; the host's PTY
// daemon and the provider's spawn-time pane binding are the only stand-ins.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { committingSpawn } from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import type { BrowserWindow } from 'electron'
import { installMainWindowAgentStatusListeners } from '../../startup/main-window/main-window-agent-status'
import { mainProcessState } from '../../startup/main-process-state'
import { registerAppWindow } from '../../window/app-window-registry'
import {
  getWindowOwnershipReader,
  setWindowOwnershipReader
} from '../../runtime/window-ownership/window-ownership-reader'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { paneKeyPtyId } from '../../ipc/pty/pane/key-state'
import { ipcMain } from 'electron'
import { registerAgentHookHandlers } from '../../ipc/agent-hooks/agent-hooks'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import {
  clearMigrationUnsupportedPty,
  setMigrationUnsupportedPty
} from '../../agent-hooks/observations/migration-unsupported-pty-state'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {}
  }
}))

afterEach(async () => {
  agentHookServer.setListener(null)
  agentHookServer.setPaneStatusClearListener(null)
  paneKeyPtyId.clear()
  await settleTeammateRig()
})

type Rig = Awaited<ReturnType<typeof rig>>

/** The host's terminals start as the desktop's do, each a live process under the id it asked for. */
function startTerminalsOnTheHost(r: Rig, onKill: (ptyId: string) => void) {
  r.runtime['graphStatus'] = 'ready'
  r.runtime.setPtyController({
    spawn: committingSpawn(r.runtime, async ({ sessionId, worktreeId }) => {
      const id = sessionId ?? `${worktreeId}@@${randomUUID()}`
      r.runtime.vouchSpawnedTerminal(id)
      return { id }
    }),
    write: () => true,
    kill: (ptyId) => (onKill(ptyId), true),
    getForegroundProcess: async () => null
  })
}

const Terminal = z.object({
  tab: z.looseObject({ id: z.string(), ptyId: z.string(), terminal: z.string() })
})

/** A terminal a device opens, bound to its pane as the provider binds a spawn. */
async function openTerminal(r: Rig, deviceId: string) {
  const { tab } = Terminal.parse(
    await r.call(deviceId, 'session.tabs.createTerminal', { worktree: `id:${r.workspace}` })
  )
  const [tabId, leafId] = tab.id.split('::')
  const paneKey = makePaneKey(tabId!, leafId!)
  paneKeyPtyId.set(paneKey, tab.ptyId)
  return { ...tab, tabId: tabId!, paneKey }
}

/** The owner's window open on the host, wired as the desktop wires its agent-status relay. */
async function besideOwnersWindow(r: Rig) {
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
  const closedListeners: (() => void)[] = []
  let destroyed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry and relay read only these members.
  const ownerWindow = {
    id: 1,
    isDestroyed: () => destroyed,
    isFocused: () => true,
    on: () => {},
    off: () => {},
    once: (event: string, listener: () => void) => {
      if (event === 'closed') {
        closedListeners.push(listener)
      }
    },
    webContents: {
      id: 1,
      isDestroyed: () => destroyed,
      once: () => {},
      send: (channel: string) => {
        probe.relays.push({ via: 'desktop', name: `sendToWindow:${channel}` })
      }
    }
  } as unknown as BrowserWindow
  registerAppWindow(ownerWindow, { kind: 'main', restore: 'none' })
  const previousOwnershipReader = getWindowOwnershipReader()
  setWindowOwnershipReader(r.runtime.windowOwnership)
  const previousRuntime = mainProcessState.core.runtime
  mainProcessState.core.runtime = r.runtime
  installMainWindowAgentStatusListeners({
    onRecordAgentState: () => {}
  })
  // Installing a window sends it the host's sleeping mail; the acts below start after that.
  await chatTabCommandsSettled()
  probe.relays.splice(0)
  return {
    probe,
    before: await probe.ownerState(),
    close: () => {
      destroyed = true
      for (const listener of closedListeners) {
        listener()
      }
      setWindowOwnershipReader(previousOwnershipReader)
      mainProcessState.core.runtime = previousRuntime
      probe.close()
    }
  }
}

/** A fixed hook time: what the relay reads of a row is its pane and state, never its age. */
const REPORTED_AT = 1_794_657_600_000

/** A hook reporting that the agent in this terminal finished. */
function finished(r: Rig, terminal: { tabId: string; paneKey: string }): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a hook's finished row, with the fields the relay reads.
  const row = {
    paneKey: terminal.paneKey,
    tabId: terminal.tabId,
    worktreeId: r.workspace,
    payload: { state: 'done', agentType: 'claude', prompt: '' },
    receivedAt: REPORTED_AT,
    stateStartedAt: REPORTED_AT
  } as unknown as EnrichedAgentHookEventPayload
  agentHookServer['onAgentStatus']?.(row)
}

it('keeps a teammate’s agent finishing off the owner’s window, sidebar record and notifications', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const ownersTerminal = await openTerminal(r, 'owner-desk')
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const owner = await besideOwnersWindow(r)
  try {
    finished(r, matesTerminal)
    agentHookServer['onPaneStatusCleared']?.({ paneKey: matesTerminal.paneKey })
    await chatTabCommandsSettled()
    expect(owner.probe.relays).toEqual([])
    expect(await owner.probe.ownerState()).toBe(owner.before)

    finished(r, ownersTerminal)
    agentHookServer['onPaneStatusCleared']?.({ paneKey: ownersTerminal.paneKey })
    expect(owner.probe.relays.map((relay) => relay.name)).toEqual([
      'sendToWindow:agentStatus:set',
      'sendToWindow:agentStatus:clear'
    ])
  } finally {
    owner.close()
  }
})

it('keeps the clear of a teammate’s terminal they closed off the owner’s window', async () => {
  const r = await rig()
  // A killed process exits later; its pane's status clears as it does, before the runtime hears it.
  const killed: string[] = []
  startTerminalsOnTheHost(r, (ptyId) => killed.push(ptyId))
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const owner = await besideOwnersWindow(r)
  try {
    await r.call('mate-desk', 'session.tabs.close', {
      worktree: `id:${r.workspace}`,
      tabId: matesTerminal.id,
      reason: 'user'
    })
    expect(killed).toEqual([matesTerminal.ptyId])
    agentHookServer['onPaneStatusCleared']?.({ paneKey: matesTerminal.paneKey })
    expect(owner.probe.relays).toEqual([])
  } finally {
    owner.close()
  }
})

it('leaves a teammate’s agent out of the statuses the owner’s window pulls on load', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const ownersTerminal = await openTerminal(r, 'owner-desk')
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  registerAgentHookHandlers(ipcMain, r.runtime)
  const rows = [ownersTerminal, matesTerminal].map((terminal) => ({
    paneKey: terminal.paneKey,
    worktreeId: r.workspace,
    payload: { state: 'done', agentType: 'claude' }
  }))
  vi.spyOn(agentHookServer, 'getStatusSnapshot').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pull reads only these fields.
    rows as unknown as ReturnType<typeof agentHookServer.getStatusSnapshot>
  )

  const pulled = z
    .array(z.looseObject({ paneKey: z.string() }))
    .parse(handlers.get('agentStatus:getSnapshot')?.())
  expect(pulled.map((row) => row.paneKey)).toEqual([ownersTerminal.paneKey])
})

it('keeps a teammate’s agent terminal and its launch recipe off the owner’s window', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const owner = await besideOwnersWindow(r)
  const launch = (deviceId: string) =>
    r.call(deviceId, 'session.tabs.createTerminal', {
      worktree: `id:${r.workspace}`,
      agent: 'claude'
    })
  try {
    await launch('mate-desk')
    await chatTabCommandsSettled()
    expect(owner.probe.relays).toEqual([])
    // The owner's own opens in the window, as the window owns the layout.
    await launch('owner-desk')
    expect(owner.probe.relays.map((relay) => relay.name)).toEqual(['revealTerminalSession'])
  } finally {
    owner.close()
  }
})

it('keeps every owner’s status, and drops a teammate’s by its workspace, its pane’s terminal or its id', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const matesTerminal = await openTerminal(r, 'mate-desk')
  // One filed under their workspace by its record alone, its id naming none of theirs.
  const filedOnly = await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const LEAF = '0f8fad5b-d9cb-469f-a165-70867728950e'
  Object.assign(r.runtime['ptysById'].get(filedOnly.ptyId)!, {
    worktreeId: K,
    tabId: filedOnly.tabId,
    paneKey: filedOnly.paneKey
  })
  // Their terminal ended: the provider let go of its pane, the runtime keeps its record.
  Object.assign(r.runtime['ptysById'].get(matesTerminal.ptyId)!, {
    tabId: matesTerminal.tabId,
    paneKey: matesTerminal.paneKey
  })
  await r.runtime.onPtyExit(matesTerminal.ptyId, 0)
  paneKeyPtyId.clear()
  // A pane the provider still binds to a teammate's terminal the runtime no longer knows.
  paneKeyPtyId.set(`mate-gone:${LEAF}`, `${K}@@serve-${LEAF}`)
  registerAgentHookHandlers(ipcMain, r.runtime)
  const row = (paneKey: string, worktreeId?: string) => ({
    paneKey,
    ...(worktreeId ? { worktreeId } : {}),
    payload: { state: 'done', agentType: 'claude' }
  })
  const owners = [
    row(`owner-tab:${LEAF}`, r.workspace),
    // Spelled another way than any saved key, a legacy numeric pane, or one nothing places.
    row(`owner-tab:${LEAF}`, r.workspace.toUpperCase()),
    row('owner-tab:0', r.workspace),
    row(`gone-tab:${LEAF}`)
  ]
  vi.spyOn(agentHookServer, 'getStatusSnapshot').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pull reads only these fields.
    [
      ...owners,
      // A teammate's, filed under their own workspace as it arrived.
      row(`mate-tab:${LEAF}`, K),
      row(matesTerminal.paneKey),
      row(filedOnly.paneKey),
      row(`mate-gone:${LEAF}`)
    ] as unknown as ReturnType<typeof agentHookServer.getStatusSnapshot>
  )

  const pulled = z
    .array(z.looseObject({ paneKey: z.string() }))
    .parse(handlers.get('agentStatus:getSnapshot')?.())
  expect(pulled.map((status) => status.paneKey)).toEqual(owners.map((status) => status.paneKey))
})

it('keeps a teammate’s terminal migration notice off the owner’s window, pushed and pulled', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const ownersTerminal = await openTerminal(r, 'owner-desk')
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  registerAgentHookHandlers(ipcMain, r.runtime)
  const owner = await besideOwnersWindow(r)
  const notice = (terminal: { ptyId: string; tabId: string }) => ({
    ptyId: terminal.ptyId,
    worktreeId: r.workspace,
    tabId: terminal.tabId,
    reason: 'legacy-numeric-pane-key' as const,
    source: 'local' as const,
    updatedAt: 1
  })
  try {
    setMigrationUnsupportedPty(notice(matesTerminal))
    clearMigrationUnsupportedPty(matesTerminal.ptyId)
    setMigrationUnsupportedPty(notice(matesTerminal))
    expect(owner.probe.relays).toEqual([])
    setMigrationUnsupportedPty(notice(ownersTerminal))
    expect(owner.probe.relays.map((relay) => relay.name)).toEqual([
      'sendToWindow:agentStatus:migrationUnsupported'
    ])

    const pulled = z
      .array(z.looseObject({ ptyId: z.string() }))
      .parse(handlers.get('agentStatus:getMigrationUnsupportedSnapshot')?.())
    expect(pulled.map((entry) => entry.ptyId)).toEqual([ownersTerminal.ptyId])
  } finally {
    clearMigrationUnsupportedPty(matesTerminal.ptyId)
    clearMigrationUnsupportedPty(ownersTerminal.ptyId)
    owner.close()
  }
})

it('closes a teammate’s terminal by its handle without telling the owner’s window', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  // A launch draft in their terminal's tab is their workspace's.
  const issued = r.runtime['handles']
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's handle table is a Map.
  const handles = issued as Map<string, NonNullable<ReturnType<typeof issued.get>>>
  const record = handles.get(matesTerminal.terminal)!
  handles.set('mate-draft', { ...record, handle: 'mate-draft', tabId: matesTerminal.tabId })
  expect(r.runtime['resolveNativeChatLaunchDraftOwner']('mate-draft')?.worktreeId).toBe(K)
  handles.delete('mate-draft')
  // Its pane, as the launch records it.
  Object.assign(r.runtime['ptysById'].get(matesTerminal.ptyId)!, {
    tabId: matesTerminal.tabId,
    paneKey: matesTerminal.paneKey
  })
  const owner = await besideOwnersWindow(r)
  const warn = vi.spyOn(console, 'warn')
  try {
    await r.runtime.closeTerminal(matesTerminal.terminal)
    await chatTabCommandsSettled()
    const listed = await r.list('mate-desk')
    expect(listed.tabs.map((tab) => tab.id)).not.toContain(matesTerminal.id)
    expect(owner.probe.relays).toEqual([])
    expect(warn.mock.calls.flat().map(String).join('\n')).not.toMatch(/window_relay/)
  } finally {
    owner.close()
  }
})

it('renames a teammate’s live terminal by its tab in their own workspace', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const pty = r.runtime['ptysById'].get(matesTerminal.ptyId)!
  Object.assign(pty, { tabId: matesTerminal.tabId, paneKey: matesTerminal.paneKey })

  await r.runtime.setMobileSessionTabProps(`id:${K}`, {
    tabId: matesTerminal.tabId,
    customTitle: 'Build'
  })
  expect(pty.manualTitle).toBe('Build')
})

it('closes a teammate’s live terminal tab by its handle in their own workspace', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r, (ptyId) => void r.runtime.onPtyExit(ptyId, 0))
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  expect((await r.list('mate-desk')).tabs.map((tab) => tab.id)).toContain(matesTerminal.id)
  const owner = await besideOwnersWindow(r)
  try {
    await r.runtime.closeTerminalTab(matesTerminal.terminal)
    await chatTabCommandsSettled()
    expect((await r.list('mate-desk')).tabs.map((tab) => tab.id)).not.toContain(matesTerminal.id)
    expect(owner.probe.relays).toEqual([])
  } finally {
    owner.close()
  }
})
