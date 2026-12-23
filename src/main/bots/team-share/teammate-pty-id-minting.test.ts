// Every way a teammate's terminal starts on the host gives it an id naming their own workspace, so the
// window guard tells it apart by its id alone, with or without its record (`windowHearsPty`). Through
// the real dispatcher and runtime; the daemon mints a missing id as it does, from the spawn's workspace.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { committingSpawn } from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  physicalReload,
  root
} from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { mintPtySessionId } from '../../daemon/sessions/pty-session-id'
import { parsePtySessionId } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  isPersonWorkspaceKey,
  personWorkspaceKey
} from '../../../shared/workspace/identity/person-workspace-key'
import { windowHearsPty } from '../../runtime/client/events/window-relay-guard'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import type * as FolderPathStatus from '../../project-groups/folder-workspace-path-status'

afterEach(settleTeammateRig)

// This process stats no remote folder; an SSH Home's folder is there, as its host would report.
vi.mock('../../project-groups/folder-workspace-path-status', async (importOriginal) => {
  const actual = await importOriginal<typeof FolderPathStatus>()
  return {
    ...actual,
    getResolvedFolderWorkspacePathStatus: async (workspace: { folderPath: string }) => ({
      path: workspace.folderPath,
      exists: true
    })
  }
})

type Rig = Awaited<ReturnType<typeof rig>>

/** The host's terminals start as the daemon starts them: under the id asked for, else one it mints. */
function startTerminalsOnTheHost(
  r: Rig,
  daemon = new Set<string>(),
  hosts: (string | null | undefined)[] = []
) {
  r.runtime['graphStatus'] = 'ready'
  r.runtime.setPtyController({
    spawn: committingSpawn(r.runtime, async ({ sessionId, worktreeId, connectionId }) => {
      hosts.push(connectionId)
      // A remote host's own id names no workspace; only the one the spawn asks for can.
      const id = sessionId ?? (connectionId ? randomUUID() : mintPtySessionId(worktreeId))
      daemon.add(id)
      r.runtime.vouchSpawnedTerminal(id)
      return { id }
    }),
    write: () => true,
    kill: (ptyId) => (daemon.delete(ptyId), true),
    getForegroundProcess: async () => null,
    listProcesses: async () =>
      [...daemon].map((id) => ({ id, cwd: root, title: '', incarnationId: `inc-${id}` }))
  })
  return daemon
}

const Tab = z.object({
  tab: z.looseObject({ id: z.string(), ptyId: z.string(), terminal: z.string() })
})

/** Every terminal the host files under a teammate's own workspace, and the workspace its id names. */
function teammatesTerminals(r: Rig) {
  return [...r.runtime['ptysById'].values()]
    .filter((pty) => isPersonWorkspaceKey(pty.worktreeId))
    .map((pty) => ({
      filed: pty.worktreeId,
      named: parsePtySessionId(pty.ptyId).worktreeId,
      heard: windowHearsPty(pty.ptyId)
    }))
}

it('names their own workspace in the id of each terminal a teammate creates, splits, or gets back after a restart', async () => {
  const r = await rig()
  const daemon = startTerminalsOnTheHost(r)
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const worktree = `id:${r.home}`
  const each = (count: number) =>
    Array.from({ length: count }, () => ({ filed: K, named: K, heard: false }))

  // Created from their client's tab list, and by their CLI.
  const opened = Tab.parse(await r.call('mate-desk', 'session.tabs.createTerminal', { worktree }))
  await r.call('mate-desk', 'terminal.create', { worktree })
  await chatTabCommandsSettled()
  expect(teammatesTerminals(r)).toEqual(each(2))

  // Split.
  await r.call('mate-desk', 'terminal.split', {
    terminal: opened.tab.terminal,
    direction: 'vertical'
  })
  await chatTabCommandsSettled()
  expect(teammatesTerminals(r)).toEqual(each(3))

  // The host restarts; the daemon kept every process and the host finds them again.
  const saved = r.profile.getWorkspaceSession('team:homes')
  const [tabId, leafId] = opened.tab.id.split('::')
  r.profile.setWorkspaceSession(
    {
      ...saved,
      terminalLayoutsByTabId: {
        ...saved.terminalLayoutsByTabId,
        [tabId!]: {
          ...saved.terminalLayoutsByTabId[tabId!]!,
          ptyIdsByLeafId: { [leafId!]: opened.tab.ptyId }
        }
      },
      terminalPtyIncarnationsByPaneKey: {
        ...saved.terminalPtyIncarnationsByPaneKey,
        [makePaneKey(tabId!, leafId!)]: `inc-${opened.tab.ptyId}`
      }
    },
    'team:homes'
  )
  const fresh = await rig({ opened: await physicalReload(r) })
  startTerminalsOnTheHost(fresh, daemon)
  await fresh.runtime['refreshPtyWorktreeRecordsWithControllerInventory']([], null)
  await chatTabCommandsSettled()
  expect(teammatesTerminals(fresh)).toContainEqual({ filed: K, named: K, heard: false })
  expect(teammatesTerminals(fresh).every(({ named }) => named === K)).toBe(true)

  // Restarted again with that process gone: their device opens its tab, which starts a new one.
  daemon.clear()
  const again = await rig({ opened: await physicalReload(fresh) })
  startTerminalsOnTheHost(again, daemon)
  await again.runtime['refreshPtyWorktreeRecordsWithControllerInventory']([], null)
  expect(teammatesTerminals(again)).toEqual([])
  await again.list('mate-desk', worktree)
  await again.call('mate-desk', 'session.tabs.activate', { worktree, tabId: opened.tab.id })
  await chatTabCommandsSettled()
  expect([...daemon].map((id) => parsePtySessionId(id).worktreeId)).toEqual([K])
  expect(teammatesTerminals(again)).toEqual(each(1))
})

it('names their own workspace in the id of each terminal a teammate starts in a Home over SSH', async () => {
  const r = await rig({ home: 'other', homeConnectionId: 'ssh-1' })
  const hosts: (string | null | undefined)[] = []
  const daemon = startTerminalsOnTheHost(r, new Set(), hosts)
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const worktree = `id:${r.home}`

  const opened = Tab.parse(await r.call('mate-desk', 'session.tabs.createTerminal', { worktree }))
  await r.call('mate-desk', 'terminal.create', { worktree })
  await r.call('mate-desk', 'terminal.split', {
    terminal: opened.tab.terminal,
    direction: 'vertical'
  })
  await chatTabCommandsSettled()
  expect(hosts).toEqual(['ssh-1', 'ssh-1', 'ssh-1'])
  expect(daemon.size).toBe(3)
  expect(teammatesTerminals(r)).toEqual(
    Array.from({ length: 3 }, () => ({ filed: K, named: K, heard: false }))
  )
})
