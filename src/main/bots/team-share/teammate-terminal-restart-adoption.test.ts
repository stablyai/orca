// A teammate's saved terminal in a shared agent's Home is adopted again after the host restarts, from the
// owner's teammate view and from the teammate's own paired client, while its process still runs. Through
// the real dispatcher, runtime, record store and stable-pane adoption; the host's PTY daemon is the only
// stand-in.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { adoptStablePane } from '../../ipc/pty/pane/adopt-stable'
import { persistFreshPaneBinding } from '../../ipc/pty/pane/fresh-pane-binding'
import { resolveStablePaneOwner } from '../../ipc/pty/pane/stable-owner'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../ipc/pty/provider/registry'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { toSshExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  answerTeammateViewCall,
  setTeammateViewHost
} from '../../ipc/runtime-environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import {
  paneSessionPartition,
  TEAMMATE_HOMES_SESSION_PARTITION as TEAM
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { openTerminal, startTerminalsOnTheHost, type Rig } from './teammate-terminals.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

const priorProvider = getLocalPtyProvider()
afterEach(async () => {
  setTeammateViewHost(null)
  setLocalPtyProvider(priorProvider)
  await settleTeammateRig()
})

/** The host after a restart: the daemon still runs every terminal it ran before, and each pane is
 *  adopted as the desktop adopts it. Returns the ids each new process was started under. */
function restartedHost(r: Rig, daemonSessions: ReadonlyMap<string, string>): string[] {
  const started: string[] = []
  startTerminalsOnTheHost(r)
  const controller = r.runtime['ptyController']!
  r.runtime.setPtyController({
    ...controller,
    spawn: async (args) => {
      const spawned = await controller.spawn!(args)
      started.push(spawned.id)
      return spawned
    },
    adoptStablePane: (args) => adoptStablePane(r.runtime, r.profile, args)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption only attaches by id.
  setLocalPtyProvider({
    spawn: async (options: { sessionId?: string; attachOnly?: boolean }) => {
      const incarnationId = options.sessionId && daemonSessions.get(options.sessionId)
      if (!options.attachOnly || !incarnationId) {
        throw new Error(`unexpected spawn: ${JSON.stringify(options)}`)
      }
      return { id: options.sessionId, incarnationId, isReattach: true }
    }
  } as unknown as IPtyProvider)
  return started
}

const savedLeaf = (r: Rig, tabId: string, partition?: string) =>
  r.profile.getWorkspaceSession(partition).terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId

const tabIds = (tabs: { tabs: { id: string }[] }) => tabs.tabs.map((tab) => tab.id)

const Activated = z.looseObject({ ok: z.literal(true) })

it.each(['paired client', 'owner view'] as const)(
  'adopts a teammate’s saved terminal after a host restart, from the %s',
  async (from) => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    const owners = await openTerminal(r, 'owner-desk')
    const mates = await openTerminal(r, 'mate-desk')
    await chatTabCommandsSettled()
    const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
    const [matesTab, matesLeaf] = mates.id.split('::')
    const [ownersTab, ownersLeaf] = owners.id.split('::')
    const daemon = new Map([
      [mates.ptyId, randomUUID()],
      [owners.ptyId, randomUUID()]
    ])
    // Old data: each binding saved by the unchanged spawn save, as builds before this fix saved it.
    for (const [worktreeId, tabId, leafId, ptyId] of [
      [K, matesTab, matesLeaf, mates.ptyId],
      [r.home, ownersTab, ownersLeaf, owners.ptyId]
    ]) {
      const binding = {
        worktreeId: worktreeId!,
        tabId: tabId!,
        leafId: leafId!,
        ptyId: ptyId!,
        incarnationId: daemon.get(ptyId!)
      }
      expect(
        await persistFreshPaneBinding(r.profile, binding, null, {
          ptyId: ptyId!,
          incarnationIds: []
        })
      ).toBe(true)
    }
    // The teammate's in their partition, the owner's in `local`.
    expect(Object.values(savedLeaf(r, matesTab!, TEAM) ?? {})).toEqual([mates.ptyId])
    expect(savedLeaf(r, matesTab!)).toBeUndefined()
    expect(Object.values(savedLeaf(r, ownersTab!) ?? {})).toEqual([owners.ptyId])
    const ownersListBefore = tabIds(await r.list('owner-desk', `id:${r.home}`))

    const fresh = await rig({ opened: await physicalReload(r) })
    const started = restartedHost(fresh, daemon)
    expect(fresh.runtime['ptysById'].get(mates.ptyId)).toBeUndefined()

    if (from === 'paired client') {
      await fresh.call('mate-desk', 'session.tabs.activate', {
        worktree: `id:${fresh.home}`,
        tabId: mates.id
      })
    } else {
      setTeammateViewHost({
        runtime: fresh.runtime,
        dispatcher: new RpcDispatcher({ runtime: fresh.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
      })
      const answer = await answerTeammateViewCall(
        {
          selector: `teammate-view:${K}`,
          method: 'session.tabs.activate',
          params: { worktree: `id:${K}`, tabId: mates.id }
        },
        true
      )
      expect(Activated.safeParse(answer).success, JSON.stringify(answer)).toBe(true)
    }
    await chatTabCommandsSettled()

    // The process that ran before the restart, not a new one.
    expect(fresh.runtime['ptysById'].get(mates.ptyId)).toMatchObject({
      worktreeId: K,
      connected: true
    })
    expect(started).toEqual([])
    expect(Object.values(savedLeaf(fresh, matesTab!, TEAM) ?? {})).toEqual([mates.ptyId])
    expect(savedLeaf(fresh, matesTab!)).toBeUndefined()
    // Its live process alone names its owner, as a cleared saved binding leaves it.
    expect(
      resolveStablePaneOwner(fresh.runtime, undefined, makePaneKey(matesTab!, matesLeaf!), K, null)
    ).toMatchObject({ ptyId: mates.ptyId })

    // The owner's own terminal adopts as before, and their list is untouched.
    await fresh.call('owner-desk', 'session.tabs.activate', {
      worktree: `id:${fresh.home}`,
      tabId: owners.id
    })
    await chatTabCommandsSettled()
    expect(fresh.runtime['ptysById'].get(owners.ptyId)).toMatchObject({
      worktreeId: fresh.home,
      connected: true
    })
    expect(started).toEqual([])
    expect(Object.values(savedLeaf(fresh, ownersTab!) ?? {})).toEqual([owners.ptyId])
    expect(tabIds(await fresh.list('owner-desk', `id:${fresh.home}`))).toEqual(ownersListBefore)
  }
)

it('keeps every other pane in the partition it was read from before, local or SSH', () => {
  for (const worktreeId of ['folder:f1', 'repo-1::/w', 'person:not-a-key']) {
    for (const connectionId of [null, undefined, '', 'conn-1']) {
      expect(paneSessionPartition(worktreeId, connectionId)).toBe(
        connectionId ? toSshExecutionHostId(connectionId) : undefined
      )
    }
  }
  expect(
    paneSessionPartition(personWorkspaceKey({ folderWorkspaceId: 'f1', ...TEAMMATE }), 'conn-1')
  ).toBe(TEAM)
})
