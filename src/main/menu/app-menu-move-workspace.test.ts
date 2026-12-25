import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, type WindowClaim } from '../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { executeMoveWorkspaceToNewWindowFromMenu } from './app-menu-move-workspace'

describe('executeMoveWorkspaceToNewWindowFromMenu for group chats', () => {
  it('claims a local group chat as kind=bot when absent from localBots but present in getLocalBotGroups', async () => {
    const groupHomeKey = folderWorkspaceKey('fw-group-creek')
    const claim = vi.fn(async () => ({ ok: true as const, windowKey: 'win-new' }))
    const sendMoveFailed = vi.fn()

    const ok = await executeMoveWorkspaceToNewWindowFromMenu({
      ownership: {
        activeWorkspaceOf: () => ({ hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: groupHomeKey }),
        claim,
        claimsSnapshot: () => ({ claims: [] })
      },
      focusedWindowKey: MAIN_WINDOW_KEY,
      focusedWindowKind: 'main',
      localBots: [{ id: 'bot-1', folderWorkspaceId: 'fw-bot-1' }],
      getLocalBotGroups: () => [{ id: 'group-creek', folderWorkspaceId: 'fw-group-creek' }],
      sendMoveFailed
    })

    expect(ok).toBe(true)
    expect(sendMoveFailed).not.toHaveBeenCalled()
    expect(claim).toHaveBeenCalledWith(
      {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: groupHomeKey,
        botId: 'group-creek'
      },
      'new-window',
      { cause: 'user', select: true }
    )
  })

  it('reuses a matching live bot/group claim when tearing off a non-primary group from a multi-claim bot window', async () => {
    const remoteHost: ExecutionHostId = 'runtime:paired-studio'
    const primaryBotHome = folderWorkspaceKey('fw-bot-primary')
    const groupHome = folderWorkspaceKey('fw-group-paired')
    const liveGroupClaim: WindowClaim = {
      kind: 'bot',
      hostId: remoteHost,
      homeWorkspaceKey: groupHome,
      botId: 'group-paired'
    }
    const claim = vi.fn(async () => ({ ok: true as const, windowKey: 'win-new' }))
    const onRemoteFolderWorkspace = vi.fn()
    const sendMoveFailed = vi.fn()

    const ok = await executeMoveWorkspaceToNewWindowFromMenu({
      ownership: {
        activeWorkspaceOf: () => ({ hostId: remoteHost, workspaceKey: groupHome }),
        claim,
        claimsSnapshot: () => ({
          claims: [
            {
              windowKey: 'win-bot-multi',
              claims: [
                {
                  kind: 'bot',
                  hostId: LOCAL_EXECUTION_HOST_ID,
                  homeWorkspaceKey: primaryBotHome,
                  botId: 'bot-primary'
                },
                liveGroupClaim
              ]
            }
          ]
        })
      },
      focusedWindowKey: 'win-bot-multi',
      focusedWindowKind: 'bot',
      localBots: [],
      onRemoteFolderWorkspace,
      sendMoveFailed
    })

    expect(ok).toBe(true)
    expect(onRemoteFolderWorkspace).not.toHaveBeenCalled()
    expect(sendMoveFailed).not.toHaveBeenCalled()
    expect(claim).toHaveBeenCalledWith(liveGroupClaim, 'new-window', {
      cause: 'user',
      select: true
    })
  })
})
