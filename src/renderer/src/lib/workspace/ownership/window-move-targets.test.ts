import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { botReleaseOwnersOf } from '../../../../../shared/window-ownership/bot-release-owners'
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
import { isExistingWindowMoveTarget, resolveExistingWindowMoveTargets } from './window-move-targets'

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

  describe('a bot nested under another claimed bot home', () => {
    const home1 = folderRow('bot-home-1')
    const worker = wt('repoA::/ws', 'repoA', { instanceId: 'iw' })
    const home2 = { ...folderRow('bot-home-2'), instanceId: 'bot-home-2' }
    const rows = [home1, worker, home2]
    const outer = botClaim('bot-home-1')
    const nested = botClaim('bot-home-2')
    const rootsOf = (windows: readonly WindowClaims[]) =>
      resolveWorkspaceMembershipRoots(
        {
          rows,
          folderRecordOf: folderParentsOf([[worker, 'bot-home-1']]),
          lineageById: { [home2.id]: lineageEdge(home2, worker) }
        },
        claimedBotHomesOf(windows)
      )
    // Built the way main publishes it, so the renderer sees what main's resolver decided.
    const snapshotOf = (windows: readonly WindowClaims[]): WindowOwnershipSnapshot => {
      const roots = rootsOf(windows)
      const releaseOwners = botReleaseOwnersOf(windows, roots)
      return {
        claims: windows,
        ownerByWorkspace: ownerByWorkspaceRecord(desiredOwners(windows, rows, roots)),
        ...(releaseOwners.size > 0
          ? { botReleaseOwnerByHome: Object.fromEntries(releaseOwners) }
          : {})
      }
    }
    const withOwnWindows = assignWindowClaim(
      assignWindowClaim([], 'win-bot-1', outer).windows,
      'win-bot-2',
      nested
    ).windows

    it('hides Main and refuses a drop on Main while it has its own window', () => {
      const snapshot = snapshotOf(withOwnWindows)
      // Releasing its claim would land it in the enclosing bot window, not Main.
      const released = releaseWindowClaims(withOwnWindows, 'win-bot-2', nested).windows
      expect(desiredOwners(released, rows, rootsOf(released)).get(wsId(home2.id))).toBe('win-bot-1')

      expect(
        resolveExistingWindowMoveTargets(nested, 'win-bot-2', snapshot).map((t) => t.windowKey)
      ).toEqual(['win-bot-1'])
      expect(isExistingWindowMoveTarget(nested, 'win-bot-2', snapshot, MAIN_WINDOW_KEY)).toBe(false)
      // The enclosing bot itself still goes back to Main.
      expect(isExistingWindowMoveTarget(outer, 'win-bot-1', snapshot, MAIN_WINDOW_KEY)).toBe(true)
    })

    it('hides Main once it has fallen into the enclosing bot window', () => {
      const inherited = releaseWindowClaims(withOwnWindows, 'win-bot-2', nested).windows
      const snapshot = snapshotOf(inherited)

      expect(isExistingWindowMoveTarget(nested, 'win-bot-1', snapshot, MAIN_WINDOW_KEY)).toBe(false)
      expect(releaseWindowClaims(inherited, 'win-bot-1', nested).affectedWindowKeys).toEqual([])
    })
  })
})
