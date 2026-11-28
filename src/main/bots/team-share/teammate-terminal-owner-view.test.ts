// A teammate's terminal in a shared agent's Home is filed under their own workspace: every owner-facing
// reader (the window's session listing, which its Home's agent resume reads; the Resource Manager's
// registry; worktree.ps; the sidebar's in teammate-terminals-sidebar-inputs) reads the owner's alone, and the teammate's own calls
// find theirs in the Home they address. Through the real dispatcher, runtime and record store.
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  physicalReload,
  root
} from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { IpcMainInvokeEvent } from 'electron'
import {
  noopPtyIpcSurface,
  setPtyHostBindings,
  type PtyIpcSurface
} from '../../ipc/pty/pty-host-bindings'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../ipc/pty/provider/registry'
import { installPtySessionListingIpcHandler } from '../../ipc/pty/ipc/session-listing'
import { listOwnerRegisteredPtys, registerPty, unregisterPty } from '../../memory/pty-registry'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { openTerminal, startTerminalsOnTheHost, type Rig } from './teammate-terminals.test-support'

const priorProvider = getLocalPtyProvider()
afterEach(async () => {
  setLocalPtyProvider(priorProvider)
  setPtyHostBindings({})
  await settleTeammateRig()
})

const ownKeyOf = (r: Rig) =>
  personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })

/** The host's daemon lists every live terminal, the window's listing asks it through the real
 *  handler, as the owner's Resource Manager and its Home's agent resume do. */
function ownerWindowListing(r: Rig, daemon: () => { id: string; worktreeId?: string }[]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only listProcesses.
  setLocalPtyProvider({
    listProcesses: async () => daemon().map((session) => ({ ...session, cwd: root, title: '' }))
  } as unknown as IPtyProvider)
  const handlers = new Map<string, Parameters<PtyIpcSurface['handle']>[1]>()
  setPtyHostBindings({
    ipc: {
      ...noopPtyIpcSurface,
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
  })
  installPtySessionListingIpcHandler({
    getLocalPtyProviderStartupPromise: () => undefined,
    ptyRecordOf: (ptyId) => r.runtime.ptyRecordOf(ptyId)
  })
  return async () =>
    z
      .array(z.looseObject({ id: z.string() }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads no field of its event without a view admission.
      .parse(await handlers.get('pty:listSessions')!({} as IpcMainInvokeEvent, undefined))
      .map((session) => session.id)
}

const PsRows = z.object({
  worktrees: z.array(z.looseObject({ worktreeId: z.string(), liveTerminalCount: z.number() }))
})
const liveTerminals = async (r: Rig, deviceId: string) =>
  PsRows.parse(await r.call(deviceId, 'worktree.ps', {})).worktrees.find(
    (row) => row.worktreeId === r.workspace
  )?.liveTerminalCount

const Listed = z.object({
  terminals: z.array(z.looseObject({ ptyId: z.string().nullable() }))
})
const listed = async (r: Rig, deviceId: string) =>
  Listed.parse(
    await r.call(deviceId, 'terminal.list', { worktree: `id:${r.workspace}` })
  ).terminals.map((row) => row.ptyId)

it('keeps every owner-facing reader as it was while a teammate’s terminal runs in the Home', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()
  const daemon: { id: string; worktreeId?: string }[] = [{ id: owners.ptyId }]
  const sessions = ownerWindowListing(r, () => daemon)
  const ownerView = async () =>
    JSON.stringify({
      sessions: await sessions(),
      ps: await liveTerminals(r, 'owner-desk'),
      terminals: await listed(r, 'owner-desk'),
      registry: listOwnerRegisteredPtys().map((pty) => pty.ptyId)
    })
  registerPty({
    ptyId: owners.ptyId,
    worktreeId: r.workspace,
    sessionId: owners.ptyId,
    paneKey: null,
    pid: process.pid
  })
  const before = await ownerView()

  const mates = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  // The daemon and the Resource Manager's registry hold it too, filed under their own workspace.
  daemon.push({ id: mates.ptyId, worktreeId: ownKeyOf(r) })
  registerPty({
    ptyId: mates.ptyId,
    worktreeId: ownKeyOf(r),
    sessionId: mates.ptyId,
    paneKey: null,
    pid: process.pid
  })
  try {
    expect(r.runtime['ptysById'].get(mates.ptyId)?.worktreeId).toBe(ownKeyOf(r))
    expect(await ownerView()).toBe(before)
  } finally {
    unregisterPty(owners.ptyId)
    unregisterPty(mates.ptyId)
  }
})

const Focus = z.object({ focus: z.looseObject({ worktreeId: z.string(), handle: z.string() }) })
const Resolved = z.object({
  terminal: z.looseObject({ handle: z.string(), worktreeId: z.string().optional() })
})

it('finds a teammate’s terminal in the Home they address: focus, resolve, split and ps', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()
  const ownersCount = await liveTerminals(r, 'owner-desk')
  const mates = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  try {
    const before = await probe.ownerState()
    const focus = Focus.parse(
      await r.call('mate-desk', 'terminal.focus', { terminal: mates.terminal })
    ).focus
    expect(focus).toMatchObject({ handle: mates.terminal, worktreeId: r.workspace })

    const [tabId, leafId] = mates.id.split('::')
    const resolved = Resolved.parse(
      await r.call('mate-desk', 'terminal.resolvePane', {
        paneKey: makePaneKey(tabId!, leafId!),
        worktreeId: r.workspace
      })
    ).terminal
    expect(resolved).toMatchObject({ handle: mates.terminal, worktreeId: r.workspace })

    await r.call('mate-desk', 'terminal.split', { terminal: mates.terminal, direction: 'vertical' })
    await chatTabCommandsSettled()
    const theirs = [...r.runtime['ptysById'].values()].filter(
      (pty) => pty.worktreeId === ownKeyOf(r)
    )
    expect(theirs).toHaveLength(2)

    // Their own terminals count in their Home's row; the owner's row counts the owner's alone.
    expect(await liveTerminals(r, 'mate-desk')).toBe((ownersCount ?? 0) + 2)
    expect(await liveTerminals(r, 'owner-desk')).toBe(ownersCount)
    expect(probe.relays.filter((relay) => relay.via !== 'window')).toEqual([])
    expect(await probe.ownerState()).toBe(before)
  } finally {
    probe.close()
  }
})

it('keeps a teammate’s terminal from an older build, minted in the Home, off the owner’s side', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  const mates = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  // An older build started it under an id minted in the Home, and saved it in their own list.
  const older = `${r.workspace}@@serve-older-teammate`
  const saved = r.profile.getWorkspaceSession(TEAM)
  const [tabId, leafId] = mates.id.split('::')
  r.profile.setWorkspaceSession(
    {
      ...saved,
      terminalLayoutsByTabId: {
        ...saved.terminalLayoutsByTabId,
        [tabId!]: {
          ...saved.terminalLayoutsByTabId[tabId!]!,
          ptyIdsByLeafId: { [leafId!]: older }
        }
      }
    },
    TEAM
  )

  const fresh = await rig({ opened: await physicalReload(r) })
  startTerminalsOnTheHost(fresh)
  // The daemon kept both; it names the Home the older one was started in.
  const daemon = [
    { id: owners.ptyId, worktreeId: fresh.workspace },
    { id: older, worktreeId: fresh.workspace }
  ]
  const kills: string[] = []
  fresh.runtime['ptyController'] = {
    ...fresh.runtime['ptyController']!,
    listProcesses: async () => daemon.map((session) => ({ ...session, cwd: root, title: '' })),
    kill: (ptyId) => {
      kills.push(ptyId)
      return true
    }
  }
  await fresh.runtime['refreshPtyWorktreeRecordsWithControllerInventory']([], null)
  const sessions = ownerWindowListing(fresh, () => daemon)

  expect(fresh.runtime['ptysById'].get(older)?.worktreeId).toBe(ownKeyOf(fresh))
  expect(await listed(fresh, 'owner-desk')).toEqual([owners.ptyId])
  expect(await listed(fresh, 'mate-desk')).toEqual([older])
  expect(await sessions()).toEqual([owners.ptyId])
  expect(kills).toEqual([])
})
