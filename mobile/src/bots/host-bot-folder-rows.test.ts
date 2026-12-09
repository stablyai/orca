import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import {
  EMPTY_BOT_SIDEBAR_FOLDER_STATE,
  getBotSidebarFolderGroupKey
} from '../../../src/shared/bots/bot-sidebar-folders'
import { getBotSidebarGroupFoldKey } from '../../../src/shared/bots/bot-sidebar-group-parents'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { WorkspaceLineage } from '../../../src/shared/worktree/lineage-types'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { mobileBotSidebarFoldKey } from './bot-sidebar-fold-store'
import { buildMobileBotEntryRows } from './host-bot-folder-rows'
import type { DrawnBotEntry } from './host-bot-entries'
import type { ListedHostBots } from './host-bot-listing'

function row(id: string): Worktree {
  return {
    worktreeId: id,
    repoId: 'repo',
    repo: 'repo',
    branch: id,
    displayName: id,
    path: `/r/${id}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
}

function group(id: string, memberIds: readonly string[]): BotGroup {
  return {
    id,
    name: id,
    hostId: 'local',
    revision: 1,
    folder: id,
    folderWorkspaceId: `home-${id}`,
    createdAt: 1,
    members: memberIds.map((botId) => ({ botId, sessionId: `session-${botId}` })),
    replyMode: { kind: 'all' }
  }
}

function botEntry(
  hostId: ExecutionHostId,
  id: string,
  preview?: NonNullable<DrawnBotEntry['preview']>
): DrawnBotEntry {
  return {
    hostKey: `${hostId}/${id}`,
    entry: { kind: 'bot', id, bot: { name: id, paused: false } },
    items: [
      {
        row: row(`${hostId}/${id}`),
        view: {
          botFacts: {
            botId: id,
            avatar: { kind: 'text', text: id },
            status: 'active',
            dot: 'active',
            foldLive: null,
            workspaceIds: [],
            line: { chatSessionId: null, links: [], waits: [] },
            statusLine: 'Idle',
            paused: false
          }
        }
      }
    ],
    activity: { signal: null, activityAt: 0, asleep: false },
    live: false,
    ...(preview ? { preview } : {})
  }
}

function preview(
  facts: Pick<NonNullable<DrawnBotEntry['preview']>, 'status' | 'unread'> & {
    attention?: boolean
    itemsNeedingYou?: number
  }
): NonNullable<DrawnBotEntry['preview']> {
  return {
    status: facts.status,
    unread: facts.unread,
    paused: false,
    ...(facts.attention === undefined ? {} : { attention: facts.attention }),
    needs: {
      line: { itemsNeedingYou: facts.itemsNeedingYou ?? 0 },
      agents: []
    }
  }
}

function groupEntry(hostId: ExecutionHostId, value: BotGroup): DrawnBotEntry {
  return {
    hostKey: `${hostId}/${value.id}`,
    entry: { kind: 'group', id: value.id, group: value },
    items: [
      {
        row: row(`home-${value.id}`),
        view: {
          botGroupFacts: {
            group: value,
            members: [],
            dot: null
          }
        }
      }
    ],
    activity: { signal: null, activityAt: 0, asleep: false },
    live: false
  }
}

function listing(
  hostId: ExecutionHostId,
  botIds: readonly string[],
  groups: readonly BotGroup[] = []
): ListedHostBots {
  const lineage: Record<string, WorkspaceLineage> = {}
  return {
    kind: 'listed',
    hostId,
    hostLabel: hostId,
    bots: botIds.map((id) => ({
      id,
      name: id,
      folderWorkspaceId: `home-${id}`,
      avatar: null,
      paused: false,
      chatSessionId: null
    })),
    hideBotCreated: true,
    view: DEFAULT_BOT_SIDEBAR_VIEW,
    workspaceLineage: lineage,
    worktreeLineage: {},
    groups
  }
}

function shape(units: ReturnType<typeof buildMobileBotEntryRows>) {
  return units.map(({ kind, key, depth, parentKeys }) => ({
    kind,
    key,
    depth,
    parentKeys
  }))
}

describe('mobile Bot folder projection', () => {
  const g1 = group('g1', ['b1', 'b2'])
  const g2 = group('g2', ['b3'])
  const arranged = [
    groupEntry(LOCAL_EXECUTION_HOST_ID, g1),
    groupEntry(LOCAL_EXECUTION_HOST_ID, g2),
    botEntry(LOCAL_EXECUTION_HOST_ID, 'b0'),
    botEntry(LOCAL_EXECUTION_HOST_ID, 'b1'),
    botEntry(LOCAL_EXECUTION_HOST_ID, 'b2'),
    botEntry(LOCAL_EXECUTION_HOST_ID, 'b3')
  ]
  const listings = [listing(LOCAL_EXECUTION_HOST_ID, ['b0', 'b1', 'b2', 'b3'], [g1, g2])]
  const folderState = {
    folders: [
      { id: 'f1', name: 'Work', parentId: null },
      { id: 'f2', name: 'Mobile', parentId: 'f1' }
    ],
    placements: { [`${LOCAL_EXECUTION_HOST_ID}/b0`]: 'f2' },
    groupParents: {
      [`${LOCAL_EXECUTION_HOST_ID}/g2`]: `${LOCAL_EXECUTION_HOST_ID}/g1`
    }
  }

  it('projects nested folders and rooms with the full parent chain', () => {
    const units = buildMobileBotEntryRows({
      arranged,
      listings,
      pairedHostId: 'paired',
      folderState,
      folderFolds: {},
      hierarchy: true
    })
    expect(shape(units)).toEqual([
      {
        kind: 'folder',
        key: 'bot-folder-row:f1',
        depth: 0,
        parentKeys: []
      },
      {
        kind: 'folder',
        key: 'bot-folder-row:f2',
        depth: 1,
        parentKeys: ['bot-folder-row:f1']
      },
      {
        kind: 'entry',
        key: 'local/b0',
        depth: 2,
        parentKeys: ['bot-folder-row:f1', 'bot-folder-row:f2']
      },
      { kind: 'entry', key: 'local/g1', depth: 0, parentKeys: [] },
      {
        kind: 'entry',
        key: 'local/g2',
        depth: 1,
        parentKeys: ['local/g1']
      },
      {
        kind: 'entry',
        key: 'local/b3',
        depth: 2,
        parentKeys: ['local/g1', 'local/g2']
      },
      {
        kind: 'entry',
        key: 'local/b1',
        depth: 1,
        parentKeys: ['local/g1']
      },
      {
        kind: 'entry',
        key: 'local/b2',
        depth: 1,
        parentKeys: ['local/g1']
      }
    ])
    expect(units[3]?.items[0]?.view.botGroupFacts).toMatchObject({
      hostKey: 'paired',
      foldKey: getBotSidebarGroupFoldKey('local/g1'),
      expanded: true
    })
  })

  it('folds a saved folder by its route-qualified device-local key', () => {
    const units = buildMobileBotEntryRows({
      arranged,
      listings,
      pairedHostId: 'paired',
      folderState,
      folderFolds: {
        [mobileBotSidebarFoldKey('paired', getBotSidebarFolderGroupKey('f1'))]: 'folded'
      },
      hierarchy: true
    })
    expect(units.map(({ key }) => key)).not.toContain('bot-folder-row:f2')
    expect(units.map(({ key }) => key)).not.toContain('local/b0')
    expect(
      units.find(({ key }) => key === 'bot-folder-row:f1')?.items[0]?.view.botFolder
    ).toMatchObject({
      expanded: false,
      hasChildren: true
    })
  })

  it('folds a room without affecting its folders or the entries beside it', () => {
    const units = buildMobileBotEntryRows({
      arranged,
      listings,
      pairedHostId: 'paired',
      folderState,
      folderFolds: {
        [mobileBotSidebarFoldKey('paired', getBotSidebarGroupFoldKey('local/g1'))]: 'folded'
      },
      hierarchy: true
    })
    expect(units.map(({ key }) => key)).not.toContain('local/g2')
    expect(units.find(({ key }) => key === 'local/g1')?.items[0]?.view.botGroupFacts).toMatchObject(
      {
        expanded: false
      }
    )
    expect(units.map(({ key }) => key)).toContain('bot-folder-row:f2')
  })

  it('lists a bot once in its folder and as a compact member in every other room', () => {
    const shared = group('shared', ['qa'])
    const other = group('other', ['qa'])
    const units = buildMobileBotEntryRows({
      arranged: [
        groupEntry(LOCAL_EXECUTION_HOST_ID, shared),
        groupEntry(LOCAL_EXECUTION_HOST_ID, other),
        botEntry(LOCAL_EXECUTION_HOST_ID, 'qa')
      ],
      listings: [listing(LOCAL_EXECUTION_HOST_ID, ['qa'], [shared, other])],
      pairedHostId: 'paired',
      folderState: EMPTY_BOT_SIDEBAR_FOLDER_STATE,
      folderFolds: {},
      hierarchy: true
    })
    expect(units.filter(({ key }) => key === 'local/qa')).toHaveLength(1)
    expect(units.find(({ kind }) => kind === 'member')?.items[0]?.view.botMember).toMatchObject({
      botId: 'qa',
      name: 'qa'
    })
  })

  it('keeps same-id bots on different hosts distinct and leaves relayed entries flat', () => {
    const units = buildMobileBotEntryRows({
      arranged: [botEntry(LOCAL_EXECUTION_HOST_ID, 'qa'), botEntry('runtime:office', 'qa')],
      listings: [listing(LOCAL_EXECUTION_HOST_ID, ['qa']), listing('runtime:office', ['qa'])],
      pairedHostId: 'paired',
      folderState: {
        ...EMPTY_BOT_SIDEBAR_FOLDER_STATE,
        folders: [{ id: 'f1', name: 'Work', parentId: null }],
        placements: { [`${LOCAL_EXECUTION_HOST_ID}/qa`]: 'f1' }
      },
      folderFolds: {},
      hierarchy: true
    })
    expect(shape(units)).toEqual([
      {
        kind: 'folder',
        key: 'bot-folder-row:f1',
        depth: 0,
        parentKeys: []
      },
      {
        kind: 'entry',
        key: 'local/qa',
        depth: 1,
        parentKeys: ['bot-folder-row:f1']
      },
      { kind: 'entry', key: 'runtime:office/qa', depth: 0, parentKeys: [] }
    ])
  })

  it('draws a flat search list without folders, room nesting or membership links', () => {
    const units = buildMobileBotEntryRows({
      arranged,
      listings,
      pairedHostId: 'paired',
      folderState,
      folderFolds: {},
      hierarchy: false
    })
    expect(units.every(({ kind, depth }) => kind === 'entry' && depth === 0)).toBe(true)
    expect(units.map(({ key }) => key)).toEqual([
      'local/g1',
      'local/g2',
      'local/b0',
      'local/b1',
      'local/b2',
      'local/b3'
    ])
  })

  it('rolls every descendant bot into a folded folder, past nested folders', () => {
    const units = buildMobileBotEntryRows({
      arranged: [
        botEntry(
          LOCAL_EXECUTION_HOST_ID,
          'working',
          preview({ status: 'working', unread: true, itemsNeedingYou: 2 })
        ),
        botEntry(
          LOCAL_EXECUTION_HOST_ID,
          'asking',
          preview({ status: 'permission', unread: false, attention: true, itemsNeedingYou: 1 })
        )
      ],
      listings: [listing(LOCAL_EXECUTION_HOST_ID, ['working', 'asking'])],
      pairedHostId: 'paired',
      folderState: {
        folders: [
          { id: 'f1', name: 'Work', parentId: null },
          { id: 'f2', name: 'Mobile', parentId: 'f1' }
        ],
        placements: {
          [`${LOCAL_EXECUTION_HOST_ID}/working`]: 'f2',
          [`${LOCAL_EXECUTION_HOST_ID}/asking`]: 'f1'
        },
        groupParents: {}
      },
      folderFolds: {
        [mobileBotSidebarFoldKey('paired', getBotSidebarFolderGroupKey('f1'))]: 'folded'
      },
      hierarchy: true,
      now: 1_000
    })
    expect(units.map(({ key }) => key)).toEqual(['bot-folder-row:f1'])
    expect(
      units.find(({ key }) => key === 'bot-folder-row:f1')?.items[0]?.view.botFolder
    ).toMatchObject({
      memberCount: 2,
      attentionCount: 3,
      workingCount: 1,
      unreadCount: 1
    })
  })

  it('labels flat search results with their folder path and ancestors to unfold', () => {
    const units = buildMobileBotEntryRows({
      arranged: [
        botEntry(LOCAL_EXECUTION_HOST_ID, 'nested'),
        botEntry(LOCAL_EXECUTION_HOST_ID, 'rooted')
      ],
      listings: [listing(LOCAL_EXECUTION_HOST_ID, ['nested', 'rooted'])],
      pairedHostId: 'paired',
      folderState: {
        folders: [
          { id: 'f1', name: 'Work', parentId: null },
          { id: 'f2', name: 'Mobile', parentId: 'f1' }
        ],
        placements: {
          [`${LOCAL_EXECUTION_HOST_ID}/nested`]: 'f2',
          [`${LOCAL_EXECUTION_HOST_ID}/rooted`]: null
        },
        groupParents: {}
      },
      folderFolds: {},
      hierarchy: false
    })
    const nested = units.find(({ key }) => key === 'local/nested')?.items[0]?.view
    expect(nested?.botFacts?.folderPath).toBe('Work / Mobile')
    expect(nested?.botSidebarReveal).toEqual({
      hostKey: 'paired',
      folderIds: ['f2', 'f1']
    })
    const rooted = units.find(({ key }) => key === 'local/rooted')?.items[0]?.view
    expect(rooted?.botFacts?.folderPath).toBeUndefined()
    expect(rooted?.botSidebarReveal).toBeUndefined()
  })
})
