import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { plannedGroupMessages } from './workspace-plan'
import { setWorkspace } from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { recordWorkspaceLaunchEntity } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { room, setup } from './bot-group-recovery.test-fixture'
import { makeTestBot } from './bot.test-fixture'

const hostRegistryMock = vi.hoisted(() => vi.fn())
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRegistryMock()
}))

it('UI-1b: plannedGroupMessages separates workspacePlan and host-verified workspaceActual, never faking actual when unverified and distinguishing actual when verified', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-plan-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const dirA = join(dir, 'west', 'same')
  const dirB = join(dir, 'east', 'same')
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })
  const folderA = randomUUID()
  const folderB = randomUUID()
  const bots = [makeTestBot({ id: 'Rose', folderWorkspaceId: 'Rose' })]
  const { groups } = setup({
    bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots },
    requireStore: () => ({
      getFolderWorkspaces: () => [
        { id: folderA, name: 'same', folderPath: dirA, executionHostId: 'local' },
        { id: folderB, name: 'same', folderPath: dirB, executionHostId: 'local' }
      ],
      getRepos: () => [],
      getAllWorktreeMetaForHost: () => ({})
    })
  })
  const groupId = randomUUID()
  const group = {
    ...room(groupId),
    members: [{ botId: 'Rose', sessionId: `bot-group-member-${groupId}-Rose` }]
  }
  groups.store.put(group)
  const serviceId = randomUUID()
  await setWorkspace(
    groups,
    {
      serviceId,
      canExecute: () => true,
      canManage: () => true,
      resolve: () => ({ path: dirA, visible: true, local: true, isHome: false })
    },
    groupId,
    { serviceId, kind: 'folder', id: `folder:${folderA}` },
    0
  )
  const msg = groups.store.append({
    id: 'm1',
    groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [
      { ...group.members[0], agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }
    ]
  })

  // Case 1: Host unavailable -> workspaceActualVerified MUST be false and workspaceActual MUST NOT copy plan
  hostRegistryMock.mockReturnValue(undefined)
  const unverified = (await plannedGroupMessages(groups, [msg]))[0].turns[0]
  expect(unverified.workspacePlan).toContain('west')
  expect(unverified.workspaceActualVerified).toBe(false)
  expect(unverified.workspaceActual).toBeUndefined()

  // Case 2: Session opened + launch entity recorded + host proves real launchDirectory (even if different, e.g., dirB) -> reported truthfully & separately!
  groups.db.db
    .prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?')
    .run(msg.turns[0].sessionId)
  await recordWorkspaceLaunchEntity(groups.db, msg.turns[0].sessionId, dirB)
  hostRegistryMock.mockReturnValue({
    deps: {
      store: {
        isSessionUnreadable: () => false,
        deletedChats: { hasSession: () => false },
        getRecord: () => ({ launchDirectory: dirB })
      }
    }
  })
  const verified = (await plannedGroupMessages(groups, [msg]))[0].turns[0]
  expect(verified.workspacePlan).toContain('west')
  expect(verified.workspaceActualVerified).toBe(true)
  expect(verified.workspaceActual).toContain('east')
})
