import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import { hostBotGroupRow } from './host-bot-group-row'
import type { WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'

const GROUP = {
  id: 'g1',
  name: 'Studio',
  hostId: 'local',
  revision: 1,
  folder: 'studio',
  folderWorkspaceId: 'fw-g1',
  createdAt: 1,
  members: [{ botId: 'b1', sessionId: 's1' }],
  formerSessionIds: [],
  replyMode: { kind: 'each' }
} as unknown as BotGroup

// The hidden home row the room is drawn over; only its display name and id are read here.
const HOME = {
  row: { worktreeId: 'fw-g1', displayName: 'studio' },
  view: {}
} as unknown as WorkspaceListItem

const draw = (hostId: ExecutionHostId, hostLabel: string): WorkspaceListItem =>
  hostBotGroupRow({
    group: GROUP,
    hostId,
    hostLabel,
    drawnHome: HOME,
    sectionListKey: 'bot-group:fw-g1',
    bots: [],
    agentByPaneKey: new Map()
  })

describe('hostBotGroupRow', () => {
  it('draws the paired computer’s room without a host, as its bots do', () => {
    const row = draw(LOCAL_EXECUTION_HOST_ID, 'This Mac')
    expect(row.view.botGroupFacts?.host).toBeUndefined()
    expect(row.row.displayName).toBe('Studio')
  })

  it('names the server a relayed room runs on, so its row says where it lives', () => {
    const server: ExecutionHostId = 'runtime:studio-mac'
    const row = draw(server, 'Studio Mac')
    expect(row.view.botGroupFacts?.host).toEqual({ id: server, label: 'Studio Mac' })
  })
})
