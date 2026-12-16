import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  BotWindowClaim,
  WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { resolveExistingWindowMoveTargets } from './window-move-targets'

function botClaim(botId: string): BotWindowClaim {
  return { kind: 'bot', hostId: LOCAL_EXECUTION_HOST_ID, homeWorkspaceKey: 'folder:home', botId }
}

describe('resolveExistingWindowMoveTargets', () => {
  it('keeps Main enabled for an offline bot but disables other bot windows', () => {
    const moving = botClaim('moving')
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'bot-a', claims: [moving] },
        { windowKey: 'bot-b', claims: [botClaim('other')] }
      ],
      ownerByWorkspace: {}
    }

    expect(
      resolveExistingWindowMoveTargets(moving, 'bot-a', snapshot, true).map(
        ({ windowKey, disabled }) => [windowKey, disabled]
      )
    ).toEqual([
      ['main', false],
      ['bot-b', true]
    ])
  })
})
