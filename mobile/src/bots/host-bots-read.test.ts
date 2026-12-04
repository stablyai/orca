import { describe, expect, it } from 'vitest'
import {
  EMPTY_BOT_SIDEBAR_FOLDER_STATE,
  type BotSidebarFolderState
} from '../../../src/shared/bots/bot-sidebar-folders'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostBotSidebarFolderFacts } from './host-bot-listing'
import { botsListRead } from './host-bots-operations'
import { ensureBotHomeChat } from './host-bots-read'

describe('ensureBotHomeChat', () => {
  it('names the agent release a refused Home Chat needs', async () => {
    const client = createFakeRpcClient()
    const opened = ensureBotHomeChat(client, 'bot-1')
    // The host's reply when a bot's Hermes is older than chats support (#46838).
    client.requests[0]?.resolve({
      id: 'rpc-1',
      ok: false,
      error: {
        code: 'runtime_error',
        message: 'Your Hermes CLI on this computer is 0.20.5. Chats need 0.23.0 or newer.',
        data: {
          refusal: {
            code: 'structured_agent_session_unsupported',
            details: {
              reason: 'hostUnsupported',
              agentInstallation: {
                agent: 'hermes',
                installedVersion: '0.20.5',
                minimumVersion: '0.23.0'
              }
            }
          }
        }
      }
    })

    // The refusal's own facts, not its copy.
    const { refusal } = await opened
    expect(refusal).toContain('Hermes')
    expect(refusal).toContain('0.20.5')
    expect(refusal).toContain('0.23.0')
  })
})

function botsReply(result: Record<string, unknown>) {
  return botsListRead.interpret({
    id: 'rpc-1',
    ok: true,
    result: {
      bots: [],
      botsEnabled: true,
      hideBotCreatedWorkspaces: false,
      ...result
    }
  })
}

describe('Bot sidebar folder compatibility', () => {
  it('reads an older host that sends no folder state as an empty tree', () => {
    const reply = botsReply({})
    expect(reply.accepted && reply.value.botSidebarFolders).toEqual(EMPTY_BOT_SIDEBAR_FOLDER_STATE)
  })

  it('salvages malformed folder state without dropping the bot list', () => {
    const reply = botsReply({
      botSidebarFolders: {
        folders: [
          { id: 'work', name: ' Work ', parentId: null },
          { id: 'work', name: 'duplicate', parentId: null },
          { id: 'blank', name: '   ', parentId: 'work' }
        ],
        placements: {
          'local/qa': 'work',
          'local/root': null,
          'local/bad': 4
        }
      }
    })
    expect(reply.accepted && reply.value.botSidebarFolders).toEqual({
      folders: [{ id: 'work', name: 'Work', parentId: null }],
      placements: { 'local/qa': 'work', 'local/root': null },
      groupParents: {}
    })
  })

  it('applies folder state only to the paired computer, never a relayed server', () => {
    const folders: BotSidebarFolderState = {
      ...EMPTY_BOT_SIDEBAR_FOLDER_STATE,
      folders: [{ id: 'work', name: 'Work', parentId: null }]
    }
    expect(hostBotSidebarFolderFacts(LOCAL_EXECUTION_HOST_ID, folders)).toEqual({
      botSidebarFolders: folders
    })
    expect(hostBotSidebarFolderFacts('runtime:office', folders)).toEqual({})
  })
})
