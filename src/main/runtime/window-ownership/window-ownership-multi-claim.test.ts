import { describe, expect, it } from 'vitest'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord
} from '../../../shared/window-ownership/window-claim-restore'
import {
  BOT_1_HOME,
  BOT_2_HOME,
  OWNERSHIP_TEST_HOST as HOST,
  REPO_A,
  WS_1,
  WS_2,
  botClaim,
  wsClaim
} from './window-ownership-service.test-fixture'

describe('multi-claim windows', () => {
  it('restores a multi-claim window on relaunch when claims[0] is gone, repairing activeWorkspace to the survivor, and prunes if all are gone', () => {
    const records: PersistedOwnershipWindowRecord[] = [
      {
        windowKey: 'win-ws',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [wsClaim(WS_1), wsClaim(WS_2)],
          view: {
            activeWorkspace: { hostId: HOST, workspaceKey: WS_1 },
            activeRepoId: null
          }
        }
      },
      {
        windowKey: 'win-bot',
        kind: 'bot',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [botClaim('bot-1', BOT_1_HOME), botClaim('bot-2', BOT_2_HOME)],
          view: {
            activeWorkspace: { hostId: HOST, workspaceKey: BOT_1_HOME },
            activeRepoId: null
          }
        }
      },
      {
        windowKey: 'win-dead',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [wsClaim('gone-repo::/work/x')],
          view: { activeWorkspace: null, activeRepoId: null }
        }
      }
    ]

    const result = pruneRestoredWindowClaims(records, {
      registeredProjects: new Set([projectIdentityOf(HOST, REPO_A)]),
      existingFolderWorkspaces: new Set([workspaceIdentityOf(HOST, BOT_2_HOME)]),
      archivedWorkspaces: new Set([workspaceIdentityOf(HOST, WS_1)]),
      existingBotIdsByHome: new Map([[workspaceIdentityOf(HOST, BOT_2_HOME), 'bot-2']])
    })

    expect(result.prunedWindowKeys).toEqual(['win-dead'])
    expect(result.restorable.map((r) => r.windowKey)).toEqual(['win-bot', 'win-ws'])

    const wsRestored = result.restorable.find((r) => r.windowKey === 'win-ws')
    expect(wsRestored?.payload.claims).toEqual([wsClaim(WS_2)])
    expect(wsRestored?.payload.view.activeWorkspace).toEqual({
      hostId: HOST,
      workspaceKey: WS_2
    })

    const botRestored = result.restorable.find((r) => r.windowKey === 'win-bot')
    expect(botRestored?.payload.claims).toEqual([botClaim('bot-2', BOT_2_HOME)])
    expect(botRestored?.payload.view.activeWorkspace).toEqual({
      hostId: HOST,
      workspaceKey: BOT_2_HOME
    })
  })
})
