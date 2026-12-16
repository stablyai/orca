import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { resolveWorkspaceMembershipRoots } from '../../../../../shared/window-ownership/project-membership-roots'
import {
  assignWindowClaim,
  releaseWindowClaims
} from '../../../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimedBotHomesOf,
  type BotWindowClaim,
  type WindowClaims,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import {
  desiredOwners,
  ownerByWorkspaceRecord
} from '../../../../../shared/window-ownership/window-owner-resolution'
import {
  botClaim,
  folderParentsOf
} from '../../../../../shared/window-ownership/window-bot-claims.test-fixture'
import {
  folderRow,
  lineageEdge,
  wsId,
  wt
} from '../../../../../shared/window-ownership/window-ownership.test-fixture'
import { resolveExistingWindowMoveTargets } from './window-move-targets'

function localBotClaim(botId: string): BotWindowClaim {
  return { kind: 'bot', hostId: LOCAL_EXECUTION_HOST_ID, homeWorkspaceKey: 'folder:home', botId }
}

describe('resolveExistingWindowMoveTargets', () => {
  it('keeps Main enabled for an offline bot but disables other bot windows', () => {
    const moving = localBotClaim('moving')
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'bot-a', claims: [moving] },
        { windowKey: 'bot-b', claims: [localBotClaim('other')] }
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

  it('never offers Main to a nested bot that releasing would leave in its enclosing bot window', () => {
    const home1 = folderRow('bot-home-1')
    const worker = wt('repoA::/ws', 'repoA', { instanceId: 'iw' })
    const home2 = { ...folderRow('bot-home-2'), instanceId: 'bot-home-2' }
    const rows = [home1, worker, home2]
    const nested = botClaim('bot-home-2')
    const ownersOf = (windows: readonly WindowClaims[]) =>
      desiredOwners(
        windows,
        rows,
        resolveWorkspaceMembershipRoots(
          {
            rows,
            folderRecordOf: folderParentsOf([[worker, 'bot-home-1']]),
            lineageById: { [home2.id]: lineageEdge(home2, worker) }
          },
          claimedBotHomesOf(windows)
        )
      )
    const snapshotOf = (windows: readonly WindowClaims[]): WindowOwnershipSnapshot => ({
      claims: windows,
      ownerByWorkspace: ownerByWorkspaceRecord(ownersOf(windows))
    })

    const before = assignWindowClaim(
      assignWindowClaim([], 'win-bot-1', botClaim('bot-home-1')).windows,
      'win-bot-2',
      nested
    ).windows
    // Main for the directly claimed nested bot releases its claim; it then inherits win-bot-1.
    const after = releaseWindowClaims(before, 'win-bot-2', nested).windows
    const inheritedOwner = ownersOf(after).get(wsId(home2.id))
    expect(inheritedOwner).toBe('win-bot-1')

    const targets = resolveExistingWindowMoveTargets(nested, 'win-bot-1', snapshotOf(after))
    expect(targets.map(({ windowKey }) => windowKey)).not.toContain(MAIN_WINDOW_KEY)
    expect(releaseWindowClaims(after, 'win-bot-1', nested).affectedWindowKeys).toEqual([])
  })
})
