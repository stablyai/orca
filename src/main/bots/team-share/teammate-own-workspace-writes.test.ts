import * as routes from '../../runtime/agent-session/launch/structured-agent-account-route'
import { createClaudeAccountRouting } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
// A teammate's tab writes in a shared agent's Home land in their own workspace on the host, through the
// headless session-tab appliers a paired server runs; their devices keep addressing the Home. Through

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  physicalReload,
  root
} from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { rig, settleTeammateRig, TEAMMATE, type Tabs } from './teammate-tabs.test-support'
import { startTerminalsOnTheHost } from './teammate-terminals.test-support'

// A Windows host's probes, so its shell answer does not depend on the machine running the test.
vi.mock('../../pty/shell-startup/git-bash', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isGitBashAvailableAsync: async () => true
}))
vi.mock('../../wsl/discovery/wsl-availability', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isWslAvailableAsync: async () => false
}))

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

const Terminal = z.object({
  tab: z.looseObject({
    id: z.string(),
    parentTabId: z.string(),
    ptyId: z.string(),
    terminal: z.string()
  })
})
const tabIds = (tabs: Tabs) => tabs.tabs.map((tab) => tab.id)
const Listed = z.object({
  terminals: z.array(z.looseObject({ ptyId: z.string().nullable(), handle: z.string() }))
})

/** `before`: what to open while the host has no window yet (a device's streams). */
async function teammateHome<T = undefined>(before?: (r: Rig) => Promise<T>) {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const openTerminal = async (deviceId: string) =>
    Terminal.parse(
      await r.call(deviceId, 'session.tabs.createTerminal', { worktree: `id:${r.home}` })
    ).tab
  // The owner works in the Home too: their own list there is a live one.
  const ownersTerminal = await openTerminal('owner-desk')
  await chatTabCommandsSettled()
  const opened = await before?.(r)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, {
    ownerPtyIds: [ownersTerminal.ptyId]
  })
  // A window that just attached is sent the whole held-mail set once, whatever happens next.
  r.runtime.parts.resume['sleptAgentControls'].sleepingMail.heldWorktrees.publish()
  await chatTabCommandsSettled()
  probe.relays.length = 0
  return { r, K, probe, openTerminal, ownersTerminal, opened }
}

it("brings a teammate's running terminal back into their own workspace after a host restart, never the owner's", async () => {
  const { r, K, probe, openTerminal, ownersTerminal } = await teammateHome()
  probe.close()
  const terminal = await openTerminal('mate-desk')
  await chatTabCommandsSettled()
  // As the spawn's commit saves its pane binding (this rig's daemon commits none).
  const saved = r.profile.getWorkspaceSession('team:homes')
  const layout = saved.terminalLayoutsByTabId[terminal.parentTabId]!
  r.profile.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...saved,
      terminalLayoutsByTabId: {
        ...saved.terminalLayoutsByTabId,
        [terminal.parentTabId]: {
          ...layout,
          ptyIdsByLeafId: { [terminal.id.split('::')[1]!]: terminal.ptyId }
        }
      },
      terminalPtyIncarnationsByPaneKey: {
        ...saved.terminalPtyIncarnationsByPaneKey,
        [makePaneKey(terminal.parentTabId, terminal.id.split('::')[1]!)]: `inc-${terminal.ptyId}`
      }
    },
    'team:homes'
  )

  const fresh = await rig({ opened: await physicalReload(r) })
  startTerminalsOnTheHost(fresh)
  // The daemon kept both processes, running in the Home's folder; the restarted host finds them.
  const daemon = new Set([terminal.ptyId, ownersTerminal.ptyId])
  const kills: string[] = []
  fresh.runtime.parts.ptyHost.ptyController = {
    ...fresh.runtime.parts.ptyHost.ptyController!,
    listProcesses: async () =>
      [...daemon].map((id) => ({ id, cwd: root, title: '', incarnationId: `inc-${id}` })),
    kill: (ptyId) => {
      kills.push(ptyId)
      return true
    }
  }
  await fresh.runtime.parts.registry.refreshRecordsWithInventory([], null)
  await chatTabCommandsSettled()

  expect(fresh.runtime.parts.records.ptysById.get(terminal.ptyId)?.worktreeId).toBe(K)
  expect(tabIds(await fresh.list('mate-phone', `id:${fresh.home}`))).toEqual([terminal.id])
  expect(tabIds(await fresh.list('owner-desk', `id:${fresh.home}`))).toEqual([ownersTerminal.id])
  expect(fresh.runtime.parts.tabs.mobileSessionTabsByWorktree.get(K)?.tabs).toHaveLength(1)

  // Their CLI, inside the terminal: it lists it alone, and a split of it is theirs too.
  const listed = Listed.parse(
    await fresh.call('mate-desk', 'terminal.list', { worktree: `id:${fresh.home}` })
  ).terminals
  expect(listed.map((row) => row.ptyId)).toEqual([terminal.ptyId])
  expect(fresh.runtime.parts.records.ptysById.get(terminal.ptyId)?.worktreeId).toBe(K)
  await fresh.call('mate-desk', 'terminal.split', {
    terminal: listed[0]!.handle,
    direction: 'vertical'
  })
  await chatTabCommandsSettled()
  const split = [...fresh.runtime.parts.records.ptysById.values()].filter(
    (pty) => !daemon.has(pty.ptyId) && pty.connected
  )
  expect(split.map((pty) => [pty.worktreeId, pty.ptyId.startsWith(`${K}@@`)])).toEqual([[K, true]])
  expect(tabIds(await fresh.list('owner-desk', `id:${fresh.home}`))).toEqual([ownersTerminal.id])
  expect(kills).toEqual([])
})

it("keeps a teammate's own workspace whole when the owner's window syncs the Home, and never names it to the owner", async () => {
  const { r, K, probe } = await teammateHome()
  probe.close()
  await mkdir(join(root, 'notes'), { recursive: true })
  await writeFile(join(root, 'notes/plan.md'), '# Plan\n')
  await r.call('mate-desk', 'session.tabs.openFile', {
    worktree: `id:${r.home}`,
    relativePath: 'notes/plan.md'
  })
  const ownerHears: string[] = []
  const stop = r.runtime.onMobileSessionTabsChanged(
    (frame) => ownerHears.push(frame.worktree),
    'owner-desk'
  )
  try {
    // The owner's window sends its frame of the Home, which never holds the teammate's workspace.
    const home = r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(r.home)!
    r.runtime.parts.tabs.syncMobileSessionTabs([home])
    await chatTabCommandsSettled()

    expect(r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(K)?.tabs).toMatchObject([
      { type: 'markdown', relativePath: 'notes/plan.md' }
    ])
    expect(ownerHears.filter((worktree) => worktree.startsWith('person:'))).toEqual([])
  } finally {
    stop()
  }
})

it('refuses a phone history paste before a kept conversation can start on the selection', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const enabled = vi
    .spyOn(routes, 'manualAccountMovesEnabled')
    .mockImplementation((agent) => agent === 'claude')
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no launch')
  })
  try {
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'person', keep: true }
    }
    for (const resume of [
      { clientMutationId: 'ai-vault-resume:old' },
      { launchAgent: 'claude' },
      { launchAgent: 'claude', resumeProviderSession: { key: 'session_id', id: 'saved' } }
    ]) {
      const reply = await r.send(
        'owner-phone',
        'session.tabs.createTerminal',
        { worktree: `id:${r.home}`, ...resume },
        'mobile'
      )
      expect(reply).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Update Orca') }
      })
    }
  } finally {
    accounts.uninstall()
    enabled.mockRestore()
  }
})
