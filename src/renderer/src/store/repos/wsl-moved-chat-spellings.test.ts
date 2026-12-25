import { describe, expect, it } from 'vitest'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { selectWslMovedChatWorkspaces } from './wsl-moved-projects'

const listed = 'app::\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
const slashed = 'app:://wsl.localhost/Ubuntu/home/u/app'
const chat = (id: string, entityId: string, worktreeId: string): Tab => ({
  id,
  entityId,
  groupId: 'g1',
  worktreeId,
  contentType: 'agent-session',
  label: entityId,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})

describe('chats of a moved project saved under two spellings of its folder', () => {
  it('lists each chat once, under the spelling Git lists', () => {
    const project = {
      kind: 'repo' as const,
      id: 'app',
      displayName: 'app',
      path: '//wsl.localhost/Ubuntu/home/u/app',
      distro: 'Ubuntu'
    }
    const both = chat('chat-1-tab', 'chat-1', listed)
    const onlySlashed = chat('chat-2-tab', 'chat-2', slashed)

    const [entry] = selectWslMovedChatWorkspaces({
      wslMovedProjects: [project],
      worktreesByRepo: {},
      folderWorkspaces: [],
      unifiedTabsByWorktree: {
        [slashed]: [chat('chat-1-tab:history-1', 'chat-1', slashed), onlySlashed],
        [listed]: [both]
      }
    })

    expect(entry.workspaces).toEqual([
      { key: slashed, chats: [onlySlashed] },
      { key: listed, chats: [both] }
    ])
  })
})
