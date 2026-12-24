import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims
} from '../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  installBotWindowTitleNeedsYouSync,
  type BotWindowTitleNeedsYouRuntime
} from './bot-window-title-needs-you'

type ClientEventListener = Parameters<BotWindowTitleNeedsYouRuntime['onClientEvent']>[0]

describe('installBotWindowTitleNeedsYouSync across window moves', () => {
  it('follows a bot needs-you badge from main into a secondary window and clears when returned to main', async () => {
    const botHomeKey = folderWorkspaceKey('bot-home-1')
    const botWsId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHomeKey)
    let claims: WindowClaims[] = []
    let owner = MAIN_WINDOW_KEY
    const listeners: ClientEventListener[] = []

    const runtime: BotWindowTitleNeedsYouRuntime = {
      onBotsWritten: () => () => {},
      onClientEvent: (listener) => {
        listeners.push(listener)
        return () => {
          const index = listeners.indexOf(listener)
          if (index !== -1) {
            listeners.splice(index, 1)
          }
        }
      },
      bots: {
        enabled: () => true,
        list: () => [{ id: 'bot-1', folderWorkspaceId: 'bot-home-1' }]
      },
      botItems: {
        needsYouCounts: vi.fn(async () => ({ counts: { 'bot-1': 2 }, at: 1 }))
      },
      windowOwnership: {
        claimsSnapshot: () => ({
          claims,
          ownerByWorkspace: owner === MAIN_WINDOW_KEY ? {} : { [botWsId]: owner }
        }),
        ownerOf: (ws) => (ws === botWsId ? owner : MAIN_WINDOW_KEY),
        hasSecondaryClaims: () => claims.length > 0
      }
    }

    const recordPaneStatus = vi.fn()
    const clearPaneStatus = vi.fn()
    const invalidateBaseTitles = vi.fn()

    const sync = installBotWindowTitleNeedsYouSync(runtime, {
      recordPaneStatus,
      clearPaneStatus,
      invalidateBaseTitles
    })

    // While owned by main, bot needs-you never sets a title badge on main.
    for (const emit of listeners) {
      emit({ type: 'botsChanged', needsYou: { counts: { 'bot-1': 2 }, at: 1 } })
    }
    expect(recordPaneStatus).not.toHaveBeenCalled()

    // Move bot-1 to secondary window win-b -> attention badge attaches to botWsId.
    owner = 'win-b'
    claims = [
      {
        windowKey: 'win-b',
        claims: [
          {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: botHomeKey,
            botId: 'bot-1'
          }
        ]
      }
    ]
    sync.syncOnOwnershipChanged()
    expect(recordPaneStatus).toHaveBeenCalledWith('bot-needs-you/bot-1', botWsId, 'attention')

    // Move bot-1 to another secondary window win-c -> attention badge stays active under new owner.
    recordPaneStatus.mockClear()
    owner = 'win-c'
    claims = [
      {
        windowKey: 'win-c',
        claims: [
          {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: botHomeKey,
            botId: 'bot-1'
          }
        ]
      }
    ]
    sync.syncOnOwnershipChanged()
    expect(recordPaneStatus).toHaveBeenCalledWith('bot-needs-you/bot-1', botWsId, 'attention')
    expect(clearPaneStatus).not.toHaveBeenCalled()

    // Return bot-1 to main -> secondary window attention badge clears cleanly.
    owner = MAIN_WINDOW_KEY
    claims = []
    sync.syncOnOwnershipChanged()
    expect(clearPaneStatus).toHaveBeenCalledWith('bot-needs-you/bot-1')

    sync.dispose()
  })
})
