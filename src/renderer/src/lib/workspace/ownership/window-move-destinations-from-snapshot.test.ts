import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type ProjectWindowClaim,
  type WindowOwnershipSnapshot,
  type WorkspaceWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { resolveWindowMoveDestinationsFromSnapshot } from './window-move-destinations-from-snapshot'

const HYDRATED = { hasDesktopWindowRpc: true, hydrated: true } as const

function wsClaim(workspaceKey: string): WorkspaceWindowClaim {
  return { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey }
}

function projClaim(repoId: string): ProjectWindowClaim {
  return { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId }
}

describe('resolveWindowMoveDestinationsFromSnapshot', () => {
  it('offers Open in New Window on Main when no secondary windows exist', () => {
    const emptySnapshot: WindowOwnershipSnapshot = { claims: [], ownerByWorkspace: {} }

    expect(
      resolveWindowMoveDestinationsFromSnapshot(wsClaim('repo-a::/tmp/a'), emptySnapshot, HYDRATED)
    ).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    })

    expect(
      resolveWindowMoveDestinationsFromSnapshot(
        wsClaim(folderWorkspaceKey('notes-1')),
        emptySnapshot,
        { ...HYDRATED, isBotHome: false }
      )
    ).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    })

    expect(
      resolveWindowMoveDestinationsFromSnapshot(projClaim('repo-a'), emptySnapshot, HYDRATED)
    ).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    })
  })

  it('keeps unpopped items on Main actionable when other pop-out windows are open', () => {
    const otherWs = wsClaim('repo-b::/tmp/b')
    const snapshot: WindowOwnershipSnapshot = {
      claims: [{ windowKey: 'win-2', windowNumber: 2, claims: [otherWs] }],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, otherWs.workspaceKey)]: 'win-2'
      }
    }

    expect(
      resolveWindowMoveDestinationsFromSnapshot(wsClaim('repo-a::/tmp/a'), snapshot, HYDRATED)
    ).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    })

    expect(
      resolveWindowMoveDestinationsFromSnapshot(projClaim('repo-a'), snapshot, HYDRATED)
    ).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    })
  })

  it('resolves pop-out release destinations for sole, set, and project windows', () => {
    const soleWs = wsClaim('repo-a::/tmp/a1')
    const setWs1 = wsClaim('repo-a::/tmp/a2')
    const setWs2 = wsClaim('repo-a::/tmp/a3')
    const projectWs = wsClaim('repo-b::/tmp/b1')
    const poppedProject = projClaim('repo-b')

    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-sole', windowNumber: 2, claims: [soleWs] },
        { windowKey: 'win-set', windowNumber: 3, claims: [setWs1, setWs2] },
        { windowKey: 'win-proj', windowNumber: 4, claims: [poppedProject] }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, soleWs.workspaceKey)]: 'win-sole',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, setWs1.workspaceKey)]: 'win-set',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, setWs2.workspaceKey)]: 'win-set',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, projectWs.workspaceKey)]: 'win-proj'
      }
    }

    // Sole workspace pop-out: cannot open another new window; can release back to Main.
    expect(resolveWindowMoveDestinationsFromSnapshot(soleWs, snapshot, HYDRATED)).toEqual({
      currentOwnerWindowKey: 'win-sole',
      canOpenInNewWindow: false,
      destinations: [
        {
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: 'Main Window',
          action: 'release',
          releaseWindowKey: 'win-sole'
        }
      ]
    })

    // Multi-workspace set window: can both open in its own window and release back to Main.
    expect(resolveWindowMoveDestinationsFromSnapshot(setWs1, snapshot, HYDRATED)).toEqual({
      currentOwnerWindowKey: 'win-set',
      canOpenInNewWindow: true,
      destinations: [
        {
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: 'Main Window',
          action: 'release',
          releaseWindowKey: 'win-set'
        }
      ]
    })

    // Mixed set without a shared parentWindowKey falls back to this item's enclosing project window.
    expect(
      resolveWindowMoveDestinationsFromSnapshot(setWs1, snapshot, {
        ...HYDRATED,
        enclosingProjectWindow: { windowKey: 'win-proj', label: 'beta-api' }
      })
    ).toEqual({
      currentOwnerWindowKey: 'win-set',
      canOpenInNewWindow: true,
      destinations: [
        {
          kind: 'project',
          windowKey: 'win-proj',
          label: 'beta-api',
          action: 'release',
          releaseWindowKey: 'win-set'
        }
      ]
    })

    // Workspace owned transitively by a project window: can pop out to a new window, no direct release.
    expect(resolveWindowMoveDestinationsFromSnapshot(projectWs, snapshot, HYDRATED)).toEqual({
      currentOwnerWindowKey: 'win-proj',
      canOpenInNewWindow: true,
      destinations: []
    })

    // Popped-out project: cannot open again, can move back to Main.
    expect(resolveWindowMoveDestinationsFromSnapshot(poppedProject, snapshot, HYDRATED)).toEqual({
      currentOwnerWindowKey: 'win-proj',
      canOpenInNewWindow: false,
      destinations: [
        {
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: 'Main Window',
          action: 'release',
          releaseWindowKey: 'win-proj'
        }
      ]
    })
  })

  it('uses snapshot parentWindowKey to target parent project, workspace, or bot windows', () => {
    const poppedProject = projClaim('repo-b')
    const nestedInProjectWs = wsClaim('repo-b::/tmp/b-nested')
    const parentWs = wsClaim('repo-a::/tmp/parent')
    const childWs = wsClaim('repo-c::/tmp/cross-project-child')
    const botHomeKey = folderWorkspaceKey('bot-home-1')
    const botWorkerWs = wsClaim('repo-a::/tmp/bot-worker')

    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-proj', windowNumber: 2, claims: [poppedProject] },
        {
          windowKey: 'win-nested-proj',
          windowNumber: 3,
          claims: [nestedInProjectWs],
          parentWindowKey: 'win-proj'
        },
        { windowKey: 'win-parent-ws', windowNumber: 4, claims: [parentWs] },
        {
          windowKey: 'win-child-ws',
          windowNumber: 5,
          claims: [childWs],
          parentWindowKey: 'win-parent-ws'
        },
        {
          windowKey: 'win-bot',
          windowNumber: 6,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: botHomeKey,
              botId: 'bot-1'
            }
          ]
        },
        {
          windowKey: 'win-bot-worker',
          windowNumber: 7,
          claims: [botWorkerWs],
          parentWindowKey: 'win-bot'
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, nestedInProjectWs.workspaceKey)]:
          'win-nested-proj',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, parentWs.workspaceKey)]: 'win-parent-ws',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, childWs.workspaceKey)]: 'win-child-ws',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botWorkerWs.workspaceKey)]: 'win-bot-worker'
      }
    }

    const describeWindow = (entry: (typeof snapshot.claims)[number]): string | null => {
      const primary = entry.claims[0]
      if (primary?.kind === 'project') {
        return 'beta-api'
      }
      if (primary?.kind === 'workspace') {
        return 'parent-ws'
      }
      if (primary?.kind === 'bot') {
        return 'Helper Bot'
      }
      return null
    }

    expect(
      resolveWindowMoveDestinationsFromSnapshot(nestedInProjectWs, snapshot, {
        ...HYDRATED,
        describeWindow
      })
    ).toEqual({
      currentOwnerWindowKey: 'win-nested-proj',
      canOpenInNewWindow: false,
      destinations: [
        {
          kind: 'project',
          windowKey: 'win-proj',
          label: 'beta-api',
          action: 'release',
          releaseWindowKey: 'win-nested-proj'
        }
      ]
    })

    expect(
      resolveWindowMoveDestinationsFromSnapshot(childWs, snapshot, {
        ...HYDRATED,
        describeWindow
      })
    ).toEqual({
      currentOwnerWindowKey: 'win-child-ws',
      canOpenInNewWindow: false,
      destinations: [
        {
          kind: 'workspace',
          windowKey: 'win-parent-ws',
          label: 'parent-ws',
          action: 'release',
          releaseWindowKey: 'win-child-ws'
        }
      ]
    })

    expect(
      resolveWindowMoveDestinationsFromSnapshot(botWorkerWs, snapshot, {
        ...HYDRATED,
        describeWindow
      })
    ).toEqual({
      currentOwnerWindowKey: 'win-bot-worker',
      canOpenInNewWindow: false,
      destinations: [
        {
          kind: 'bot',
          windowKey: 'win-bot',
          label: 'Helper Bot',
          action: 'release',
          releaseWindowKey: 'win-bot-worker'
        }
      ]
    })

    // Without describeWindow, falls back to the window's stable display number ("Window 2").
    expect(
      resolveWindowMoveDestinationsFromSnapshot(nestedInProjectWs, snapshot, HYDRATED)
    ).toEqual({
      currentOwnerWindowKey: 'win-nested-proj',
      canOpenInNewWindow: false,
      destinations: [
        {
          kind: 'project',
          windowKey: 'win-proj',
          label: 'Window 2',
          action: 'release',
          releaseWindowKey: 'win-nested-proj'
        }
      ]
    })
  })

  it('omits window actions for floating, bot-home, folder-group, unhydrated, and non-desktop contexts', () => {
    const botHomeKey = folderWorkspaceKey('bot-home-1')
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-bot',
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: botHomeKey,
              botId: 'bot-1'
            }
          ]
        }
      ],
      ownerByWorkspace: {}
    }

    expect(
      resolveWindowMoveDestinationsFromSnapshot(
        wsClaim(FLOATING_TERMINAL_WORKTREE_ID),
        snapshot,
        HYDRATED
      )
    ).toBeNull()

    expect(
      resolveWindowMoveDestinationsFromSnapshot(wsClaim(folderWorkspaceKey('bot-2')), snapshot, {
        ...HYDRATED,
        isBotHome: true
      })
    ).toBeNull()

    expect(
      resolveWindowMoveDestinationsFromSnapshot(wsClaim(botHomeKey), snapshot, HYDRATED)
    ).toBeNull()

    expect(
      resolveWindowMoveDestinationsFromSnapshot(
        projClaim(folderWorkspaceRepoId('group-1')),
        snapshot,
        HYDRATED
      )
    ).toBeNull()

    expect(
      resolveWindowMoveDestinationsFromSnapshot(wsClaim('repo-a::/tmp/a'), snapshot, {
        hasDesktopWindowRpc: true,
        hydrated: false
      })
    ).toBeNull()

    expect(
      resolveWindowMoveDestinationsFromSnapshot(wsClaim('repo-a::/tmp/a'), snapshot, {
        hasDesktopWindowRpc: false,
        hydrated: true
      })
    ).toBeNull()
  })
})
