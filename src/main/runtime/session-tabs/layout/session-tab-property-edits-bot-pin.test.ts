// Regression guard: session.tabs.setTabProps pins main-owned Bot side chats while keeping Home first,
// still refuses Home unpins and teammate/non-layout side-chat pins.
import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import {
  TEAMMATE_HOMES_SESSION_PARTITION as TEAM,
  type WorkspaceSessionPartitionId
} from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { botHomeSessionId } from '../chat/bot-home-snapshot'

const BOT_ID = 'bot-1'
const BOT_FOLDER_ID = 'bot-folder-1'
const BOT_WORKSPACE = folderWorkspaceKey(BOT_FOLDER_ID)
const TEAMMATE_WORKSPACE = personWorkspaceKey({
  botId: BOT_ID,
  folderWorkspaceId: BOT_FOLDER_ID,
  accountId: 'teammate-1'
})
const HOME_SESSION_ID = 'session-home'
const SIDE_1_SESSION_ID = 'session-side-1'
const SIDE_2_SESSION_ID = 'session-side-2'

type SavedChat = { id: string; entityId: string; label: string }

const OWNER_CHATS: SavedChat[] = [
  { id: 'tab-home', entityId: HOME_SESSION_ID, label: 'Home' },
  { id: 'tab-side-1', entityId: SIDE_1_SESSION_ID, label: 'Side 1' },
  { id: 'tab-side-2', entityId: SIDE_2_SESSION_ID, label: 'Side 2' }
]
const TEAMMATE_CHATS: SavedChat[] = [
  { id: 'tab-teammate-home', entityId: 'teammate-home', label: 'Home' },
  { id: 'tab-teammate-side', entityId: 'teammate-side', label: 'Teammate Side' }
]

/** A saved list of chats with only the first, its Home, pinned. */
function savedChatList(workspace: string, groupId: string, chats: SavedChat[]) {
  return {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {
      [workspace]: chats.map((chat, index) => ({
        ...chat,
        groupId,
        worktreeId: workspace,
        contentType: 'agent-session' as const,
        agentSessionAgent: 'codex' as const,
        customLabel: null,
        color: null,
        sortOrder: index,
        createdAt: index + 1,
        isPinned: index === 0
      }))
    },
    tabGroups: {
      [workspace]: [
        {
          id: groupId,
          worktreeId: workspace,
          activeTabId: chats[0].id,
          tabOrder: chats.map((chat) => chat.id)
        }
      ]
    },
    activeGroupIdByWorktree: { [workspace]: groupId }
  }
}

async function createRuntimeRig(options?: { mainOwned?: boolean }) {
  const mainOwned = options?.mainOwned ?? true
  const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>([
    ['local', savedChatList(BOT_WORKSPACE, 'group-1', OWNER_CHATS)],
    [TEAM, savedChatList(TEAMMATE_WORKSPACE, 'group-t', TEAMMATE_CHATS)]
  ])
  const sessionOf = (hostId?: string | null): WorkspaceSessionState =>
    sessions.get(resolveHostId(hostId)) ?? getDefaultWorkspaceSession()
  const written = new Set<(hostId: WorkspaceSessionPartitionId | null) => void>()
  const write = (next: WorkspaceSessionState, hostId?: string | null): void => {
    const partition = resolveHostId(hostId)
    sessions.set(partition, next)
    for (const listener of written) {
      listener(partition)
    }
  }
  const bot = makeTestBot({
    id: BOT_ID,
    name: 'Test Bot',
    folderWorkspaceId: BOT_FOLDER_ID,
    chatSessionId: HOME_SESSION_ID,
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: 'teammate-1',
        email: 'teammate@example.com',
        addedAt: 1,
        homeSessionId: 'teammate-home'
      }
    ]
  })
  const store = partialRuntimeStore({
    getSettings: () => ({ botsEnabled: true }),
    getBots: () => [bot],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [
      {
        id: BOT_FOLDER_ID,
        projectGroupId: 'group-1',
        name: 'Bot Workspace',
        folderPath: '/work/bot-workspace',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        manualOrder: 0,
        lastActivityAt: 0,
        createdAt: 1,
        updatedAt: 1,
        workspaceStatus: 'active'
      }
    ],
    getWorkspaceSession: sessionOf,
    getWorkspaceSessionHostIds: () => ['local'],
    getAllWorkspaceSessionPartitionIds: () => ['local', TEAM],
    onWorkspaceSessionWritten: (listener) => {
      written.add(listener)
      return () => written.delete(listener)
    },
    parts: {
      sessionSnapshots: {
        setWorkspaceSession: (next, hostId) => write(next, hostId)
      }
    },
    applyLayoutCommand: async (command, hostIds = [], run = {}) => {
      const live = {
        ...run.live,
        visibility: run.visibility,
        leadChatOf: (workspace: string) => botHomeSessionId(store, workspace)
      }
      const change = applyCommandToSession(
        resolveHostId(hostIds[0]),
        sessionOf(hostIds[0]),
        command,
        undefined,
        live
      )
      if (change.session) {
        write(change.session, hostIds[0])
      }
      if (change.value.ok && change.effects) {
        run.onEffects?.(change.effects, change.value.result)
      }
      return change.value
    }
  })

  const runtime = new OrcaRuntimeService(store)
  if (mainOwned) {
    await runtime.parts.graph.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  } else {
    runtime.parts.tabs.storeMobileSessionSnapshot(BOT_WORKSPACE, {
      worktree: BOT_WORKSPACE,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: 'group-1',
      activeTabId: `agent-session:${HOME_SESSION_ID}`,
      activeTabType: 'agent-session',
      tabs: [
        {
          type: 'agent-session',
          id: `agent-session:${HOME_SESSION_ID}`,
          sessionId: HOME_SESSION_ID,
          agent: 'codex',
          title: 'Home',
          isPinned: true,
          isActive: true
        },
        {
          type: 'agent-session',
          id: `agent-session:${SIDE_1_SESSION_ID}`,
          sessionId: SIDE_1_SESSION_ID,
          agent: 'codex',
          title: 'Side 1',
          isPinned: false,
          isActive: false
        }
      ]
    })
  }

  return {
    runtime,
    session: sessionOf
  }
}

describe('SessionTabPropertyEdits bot side-chat pin rules', () => {
  it('pins and unpins a main-owned bot side chat via session.tabs.setTabProps while keeping Home first', async () => {
    const { runtime, session } = await createRuntimeRig()

    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(BOT_WORKSPACE, {
        tabId: `agent-session:${SIDE_2_SESSION_ID}`,
        isPinned: true
      })
    ).resolves.toEqual({ updated: true })

    expect(
      session().unifiedTabs?.[BOT_WORKSPACE]?.find((tab) => tab.id === 'tab-side-2')?.isPinned
    ).toBe(true)
    expect(session().tabGroups?.[BOT_WORKSPACE]?.[0]?.tabOrder).toEqual([
      'tab-home',
      'tab-side-2',
      'tab-side-1'
    ])

    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(BOT_WORKSPACE, {
        tabId: `agent-session:${SIDE_2_SESSION_ID}`,
        isPinned: false
      })
    ).resolves.toEqual({ updated: true })

    expect(
      session().unifiedTabs?.[BOT_WORKSPACE]?.find((tab) => tab.id === 'tab-side-2')?.isPinned
    ).toBe(false)
    expect(session().tabGroups?.[BOT_WORKSPACE]?.[0]?.tabOrder).toEqual([
      'tab-home',
      'tab-side-2',
      'tab-side-1'
    ])
  })

  it('still refuses unpinning the bot Home chat', async () => {
    const { runtime, session } = await createRuntimeRig()

    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(BOT_WORKSPACE, {
        tabId: `agent-session:${HOME_SESSION_ID}`,
        isPinned: false
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: "A bot's Home chat stays pinned"
    })
    expect(
      session().unifiedTabs?.[BOT_WORKSPACE]?.find((tab) => tab.id === 'tab-home')?.isPinned
    ).toBe(true)
  })

  it('refuses a side-chat pin and a Home unpin in the teammate list main holds', async () => {
    const { runtime, session } = await createRuntimeRig()
    expect(
      runtime.parts.mainSurfaces.started?.ownedTabOf(
        TEAMMATE_WORKSPACE,
        'agent-session:teammate-side'
      )?.id
    ).toBe('tab-teammate-side')
    const saved = session(TEAM)

    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(`id:${TEAMMATE_WORKSPACE}`, {
        tabId: 'agent-session:teammate-side',
        isPinned: true
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: "A bot's side chats can't be pinned"
    })
    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(`id:${TEAMMATE_WORKSPACE}`, {
        tabId: 'agent-session:teammate-home',
        isPinned: false
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: "A bot's Home chat stays pinned"
    })
    expect(session(TEAM)).toBe(saved)
  })

  it('still refuses pinning a bot side chat on the legacy non-main-layout fallback path', async () => {
    const { runtime } = await createRuntimeRig({ mainOwned: false })

    await expect(
      runtime.parts.tabEdits.setMobileSessionTabProps(BOT_WORKSPACE, {
        tabId: `agent-session:${SIDE_1_SESSION_ID}`,
        isPinned: true
      })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: "A bot's side chats can't be pinned"
    })
  })
})
