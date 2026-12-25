// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups, retainListedBotGroupHosts } from '@/lib/bot-group-catalog-snapshot'
import { keepBotHostList } from '@/lib/bot-host-kept-lists'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { useAppStore } from '@/store/index'
import { installSetWindowSelectionSync } from './set-window-selection-sync'
import { createProjectMovePauseFollower } from '@/components/sidebar/workspace-actions/sleep/project-move-pause-follower'
import { installWindowOwnershipSelectionSync } from './window-ownership-selection-sync'

const initialStoreState = useAppStore.getState()
const FOLDER_ID = '11111111-2222-4333-8444-555555555555'
const OLD_FOLDER_KEY = folderWorkspaceKey(FOLDER_ID)
const NEW_WORKTREE_KEY = `repo-anchor::/projects/root::workspace:${FOLDER_ID}`
const SIBLING_WORKTREE_KEY = 'repo-sibling::/projects/sibling'
const REMOTE_HOST: ExecutionHostId = 'runtime:paired-box'

function makeWorktree(
  id: string,
  repoId: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Worktree {
  return {
    id,
    repoId,
    hostId,
    path: '/projects/root',
    head: 'HEAD',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
}

function makeFolderWorkspace(
  id: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): FolderWorkspace {
  return {
    id,
    projectGroupId: 'grp-twin',
    name: 'Local chat',
    folderPath: '/projects/root',
    executionHostId,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

function stubWindowIdentity(
  windowKey: string,
  windowKind: 'workspace' | 'tab' | 'main' | 'bot',
  runtimeCall?: (req: unknown) => Promise<unknown>
): void {
  vi.stubGlobal('window', {
    api: {
      ownership: {
        windowKey,
        windowKind
      },
      ...(runtimeCall ? { runtime: { call: runtimeCall } } : {})
    }
  })
}

describe('window selection preservation across local workspace migration', () => {
  const unsubs: (() => void)[] = []

  beforeEach(() => {
    useAppStore.setState(initialStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  })

  afterEach(() => {
    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    vi.unstubAllGlobals()
  })

  it('keeps active selection on the upgraded workspace (not null and not a second claimed sibling) while catalog refresh is still pending behind a held profile flush', () => {
    const winKey = 'win-workspace'
    stubWindowIdentity(winKey, 'workspace')

    const siblingWorktree = makeWorktree(SIBLING_WORKTREE_KEY, 'repo-sibling')
    const upgradedWorktree = makeWorktree(NEW_WORKTREE_KEY, 'repo-anchor')
    const oldFolder = makeFolderWorkspace(FOLDER_ID)

    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaces: [oldFolder],
      worktreesByRepo: { 'repo-sibling': [siblingWorktree] }
    })

    const oldLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)
    const newLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, NEW_WORKTREE_KEY)
    const siblingIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SIBLING_WORKTREE_KEY)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY },
              {
                kind: 'workspace',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: SIBLING_WORKTREE_KEY
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [oldLocalIdentity]: winKey,
          [siblingIdentity]: winKey
        }
      },
      { hydrated: true }
    )

    installSetWindowSelectionSync(unsubs)
    expect(useAppStore.getState().activeWorktreeId).toBe(OLD_FOLDER_KEY)

    const observedActiveIds: (string | null)[] = []
    unsubs.push(
      useAppStore.subscribe((next, prev) => {
        if (next.activeWorktreeId !== prev.activeWorktreeId) {
          observedActiveIds.push(next.activeWorktreeId)
        }
      })
    )

    // Main remaps ownership and broadcasts immediately while profile flush is still held (catalog still lacks NEW_WORKTREE_KEY).
    const migratedSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: winKey,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: NEW_WORKTREE_KEY },
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: SIBLING_WORKTREE_KEY
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [newLocalIdentity]: winKey,
        [siblingIdentity]: winKey
      },
      migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
    }
    setWindowOwnershipSnapshot(migratedSnapshot, { hydrated: true })

    // Before catalog refresh lands, selection must already be on NEW_WORKTREE_KEY (never null, never switched to SIBLING_WORKTREE_KEY).
    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(NEW_WORKTREE_KEY))
    expect(observedActiveIds).toEqual([NEW_WORKTREE_KEY])

    // Once the held profile flush resolves and catalog refreshes, selection remains on NEW_WORKTREE_KEY.
    useAppStore.setState({
      folderWorkspaces: [],
      worktreesByRepo: {
        'repo-sibling': [siblingWorktree],
        'repo-anchor': [upgradedWorktree]
      }
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(NEW_WORKTREE_KEY))
  })

  it('does not blank a single-claim workspace window while catalog refresh is pending', () => {
    const winKey = 'win-single-workspace'
    stubWindowIdentity(winKey, 'workspace')

    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID)],
      worktreesByRepo: {}
    })

    const oldLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)
    const newLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, NEW_WORKTREE_KEY)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY }
            ]
          }
        ],
        ownerByWorkspace: { [oldLocalIdentity]: winKey }
      },
      { hydrated: true }
    )

    installSetWindowSelectionSync(unsubs)

    const observedActiveIds: (string | null)[] = []
    unsubs.push(
      useAppStore.subscribe((next, prev) => {
        if (next.activeWorktreeId !== prev.activeWorktreeId) {
          observedActiveIds.push(next.activeWorktreeId)
        }
      })
    )

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: NEW_WORKTREE_KEY }
            ]
          }
        ],
        ownerByWorkspace: { [newLocalIdentity]: winKey },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )

    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(observedActiveIds).toEqual([NEW_WORKTREE_KEY])
  })

  it('rekeys a tab window active selection immediately and leaves paired-host twins untouched', () => {
    // 1. Paired-host twin in a workspace window is NOT rekeyed by a local migration.
    const remoteWin = 'win-remote-workspace'
    stubWindowIdentity(remoteWin, 'workspace')
    const remoteIdentity = workspaceIdentityOf(REMOTE_HOST, OLD_FOLDER_KEY)
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: REMOTE_HOST,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID, REMOTE_HOST)],
      worktreesByRepo: {}
    })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: remoteWin,
            claims: [{ kind: 'workspace', hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY }]
          }
        ],
        ownerByWorkspace: { [remoteIdentity]: remoteWin }
      },
      { hydrated: true }
    )
    installSetWindowSelectionSync(unsubs)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: remoteWin,
            claims: [{ kind: 'workspace', hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY }]
          }
        ],
        ownerByWorkspace: { [remoteIdentity]: remoteWin },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )

    expect(useAppStore.getState().activeWorktreeId).toBe(OLD_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }

    // 2. Local tab window rekeys activeWorktreeId immediately before catalog refresh lands.
    const tabWin = 'win-tab'
    stubWindowIdentity(tabWin, 'tab')
    const newLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, NEW_WORKTREE_KEY)
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID)],
      worktreesByRepo: {}
    })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: tabWin,
            claims: [
              {
                kind: 'group',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: OLD_FOLDER_KEY,
                groupId: 'grp-editor'
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)]: 'win-ws'
        }
      },
      { hydrated: true }
    )
    installWindowOwnershipSelectionSync(unsubs)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: tabWin,
            claims: [
              {
                kind: 'group',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: NEW_WORKTREE_KEY,
                groupId: 'grp-editor'
              }
            ]
          }
        ],
        ownerByWorkspace: { [newLocalIdentity]: 'win-ws' },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )

    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(NEW_WORKTREE_KEY))
  })

  it.each([
    { kind: 'workspace', when: 'now' },
    { kind: 'tab', when: 'user-input' }
  ] as const)(
    'leaves what a project move paused unselected in a $kind window until it resumes ($when)',
    async ({ kind, when }) => {
      const winKey = 'win-second'
      const appWindow = Object.assign(new EventTarget(), {
        api: { ownership: { windowKey: winKey, windowKind: kind } }
      })
      vi.stubGlobal('window', appWindow)
      const place = { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: SIBLING_WORKTREE_KEY } as const
      const claim: WindowClaim =
        kind === 'tab'
          ? { ...place, kind: 'group', groupId: 'grp-tab' }
          : { ...place, kind: 'workspace' }
      useAppStore.setState({
        workspaceSessionReady: true,
        activeView: 'terminal',
        activeWorktreeId: SIBLING_WORKTREE_KEY,
        activeWorkspaceKey: worktreeWorkspaceKey(SIBLING_WORKTREE_KEY),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        worktreesByRepo: { 'repo-sibling': [makeWorktree(SIBLING_WORKTREE_KEY, 'repo-sibling')] }
      })
      setWindowOwnershipSnapshot(
        {
          claims: [{ windowKey: winKey, claims: [claim] }],
          ownerByWorkspace: {
            [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SIBLING_WORKTREE_KEY)]: winKey
          }
        },
        { hydrated: true }
      )
      installWindowOwnershipSelectionSync(unsubs)
      installSetWindowSelectionSync(unsubs)
      const pause = createProjectMovePauseFollower(() => {})

      await pause.request({
        requestId: 'move-1',
        protocol: 1,
        phase: 'prepare',
        worktreeIds: [SIBLING_WORKTREE_KEY]
      })
      useAppStore.getState().setActiveWorktree(null)
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
      await pause.request({ phase: 'resume', worktreeIds: [SIBLING_WORKTREE_KEY], when })
      if (when === 'user-input') {
        expect(useAppStore.getState().activeWorktreeId).toBeNull()
        appWindow.dispatchEvent(new Event('focus'))
        expect(useAppStore.getState().activeWorktreeId).toBeNull()
        appWindow.dispatchEvent(new Event('pointerdown'))
      }
      expect(useAppStore.getState().activeWorktreeId).toBe(SIBLING_WORKTREE_KEY)
    }
  )

  it('releases only the missing remote bot claim in a mixed window and falls back to the surviving workspace', () => {
    const winKey = 'win-mixed'
    const runtimeCall = vi.fn().mockResolvedValue({ ok: true, data: { ok: true } })
    stubWindowIdentity(winKey, 'bot', runtimeCall)

    const remoteBotHomeKey = folderWorkspaceKey('22222222-3333-4444-8555-666666666666')
    const missingBotClaim = {
      kind: 'bot' as const,
      hostId: REMOTE_HOST,
      homeWorkspaceKey: remoteBotHomeKey,
      botId: 'remote-bot-gone'
    }
    const localWorkspace = makeWorktree(SIBLING_WORKTREE_KEY, 'repo-sibling')
    const workspaceClaim = {
      kind: 'workspace' as const,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: SIBLING_WORKTREE_KEY
    } satisfies WindowClaim

    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([], { threadReplies: false, webhooks: undefined }, REMOTE_HOST)
    publishBotGroups([], REMOTE_HOST)
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [],
      worktreesByRepo: { 'repo-sibling': [localWorkspace] }
    })
    setWindowOwnershipSnapshot(
      {
        claims: [{ windowKey: winKey, claims: [missingBotClaim, workspaceClaim] }],
        ownerByWorkspace: {
          [workspaceIdentityOf(REMOTE_HOST, remoteBotHomeKey)]: winKey,
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SIBLING_WORKTREE_KEY)]: winKey
        }
      },
      { hydrated: true }
    )

    try {
      installSetWindowSelectionSync(unsubs)

      // Must release only the missing remote bot claim, never the whole mixed window.
      const releaseCalls = runtimeCall.mock.calls.filter((call) => {
        const req: unknown = call[0]
        return (
          typeof req === 'object' &&
          req !== null &&
          'method' in req &&
          req.method === 'window.release'
        )
      })
      expect(releaseCalls).toHaveLength(1)
      expect(releaseCalls[0]?.[0]).toEqual({
        method: 'window.release',
        params: { windowKey: winKey, item: missingBotClaim, select: false }
      })
      // Active selection falls back to the surviving workspace claim.
      expect(useAppStore.getState().activeWorktreeId).toBe(SIBLING_WORKTREE_KEY)
    } finally {
      setBotHostListing({
        hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
        updateNeeded: []
      })
    }
  })

  it('keeps a paired group claim alive when the host bot list is live, and retries release after a failed missing-bot release', async () => {
    const winKey = 'win-bot-remote-group'
    const remoteHost: ExecutionHostId = 'runtime:paired-group-check'
    const groupHomeKey = folderWorkspaceKey('fw-remote-group')
    const remoteGroup: BotGroup = {
      id: 'group-remote-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: 'Paired Crew',
      revision: 1,
      folder: 'group-paired-crew',
      folderWorkspaceId: 'fw-remote-group',
      createdAt: 1,
      members: [],
      replyMode: { kind: 'all' }
    }
    const releaseCalls: unknown[] = []
    let releaseAttempt = 0
    const runtimeCall = vi.fn(async (req: unknown) => {
      releaseCalls.push(req)
      releaseAttempt += 1
      return releaseAttempt === 1
        ? { ok: false, error: 'busy' }
        : { ok: true, result: { ok: true } }
    })

    stubWindowIdentity(winKey, 'bot', runtimeCall)
    useAppStore.setState({ workspaceSessionReady: true })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              {
                kind: 'bot',
                hostId: remoteHost,
                homeWorkspaceKey: groupHomeKey,
                botId: remoteGroup.id
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(remoteHost, groupHomeKey)]: winKey
        }
      },
      { hydrated: true }
    )

    // Stale cached group list predates this new paired group; live bot list arrives first -> must NOT release.
    keepBotHostList(remoteHost, {
      groups: [
        {
          ...remoteGroup,
          id: 'group-stale-earlier',
          name: 'Earlier Crew',
          folder: 'group-earlier-crew',
          folderWorkspaceId: 'fw-earlier-group'
        }
      ]
    })
    setBotHostListing({ hosts: [{ hostId: remoteHost, state: 'live' }], updateNeeded: [] })
    retainListedBotGroupHosts()
    publishBots([], { threadReplies: false, webhooks: undefined }, remoteHost)
    installSetWindowSelectionSync(unsubs)
    expect(releaseCalls).toHaveLength(0)

    // Live group list lands containing the paired group -> still must NOT release.
    publishBotGroups([remoteGroup], remoteHost)
    expect(releaseCalls).toHaveLength(0)

    // Group is genuinely deleted (empty group list) -> release is attempted and fails once; next reconcile retries.
    publishBotGroups([], remoteHost)
    await vi.waitFor(() => expect(releaseCalls).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Trigger another reconcile after the failed attempt: claim must not be stranded.
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              {
                kind: 'bot',
                hostId: remoteHost,
                homeWorkspaceKey: groupHomeKey,
                botId: remoteGroup.id
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(remoteHost, groupHomeKey)]: winKey
        }
      },
      { hydrated: true }
    )
    await vi.waitFor(() => expect(releaseCalls).toHaveLength(2))

    setBotHostListing({ hosts: [], updateNeeded: [] })
    retainListedBotGroupHosts()
    localStorage.clear()
  })

  it('does not reopen a closed group room on fallback selection after a sibling moves out, or on restore', async () => {
    const winKey = 'win-bot-fallback'
    const groupAFolderId = 'fw-group-a'
    const groupAWs = folderWorkspaceKey(groupAFolderId)
    const botBFolderId = 'fw-bot-b'
    const botBWs = folderWorkspaceKey(botBFolderId)
    const groupA: BotGroup = {
      id: 'group-a',
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: 'Group A',
      revision: 1,
      folder: 'group-a',
      folderWorkspaceId: groupAFolderId,
      createdAt: 1,
      members: [],
      replyMode: { kind: 'all' }
    }
    const rpcCalls: unknown[] = []
    const fetchFolderWorkspaces = vi.fn(async () => {})
    stubWindowIdentity(
      winKey,
      'bot',
      vi.fn(async (req: unknown) => {
        rpcCalls.push(req)
        return { ok: true, result: { ok: true } }
      })
    )
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    publishBots([], { threadReplies: false, webhooks: undefined })
    publishBotGroups([groupA])
    useAppStore.setState({
      workspaceSessionReady: true,
      activeWorktreeId: botBWs,
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [
        {
          id: groupAFolderId,
          projectGroupId: 'pg-bots',
          name: 'Group A',
          folderPath: '/tmp/group-a',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: botBFolderId,
          projectGroupId: 'pg-bots',
          name: 'Bot B',
          folderPath: '/tmp/bot-b',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 1,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      unifiedTabsByWorktree: {
        [groupAWs]: [
          {
            id: 'term-a',
            entityId: 'term-a',
            groupId: 'grp-a',
            worktreeId: groupAWs,
            contentType: 'terminal',
            label: 'Shell',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      fetchFolderWorkspaces
    })

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                homeWorkspaceKey: groupAWs,
                botId: groupA.id
              },
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                homeWorkspaceKey: botBWs,
                botId: 'bot-b'
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, groupAWs)]: winKey,
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botBWs)]: winKey
        }
      },
      { hydrated: true }
    )
    installSetWindowSelectionSync(unsubs)

    // Move B out so this window falls back to group A (whose room was deliberately closed): must NOT reopen A's room.
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                homeWorkspaceKey: groupAWs,
                botId: groupA.id
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, groupAWs)]: winKey
        }
      },
      { hydrated: true }
    )
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(useAppStore.getState().activeWorktreeId).toBe(groupAWs)
    expect(fetchFolderWorkspaces).not.toHaveBeenCalled()
    expect(rpcCalls).toEqual([])

    setBotHostListing({ hosts: [], updateNeeded: [] })
    retainListedBotGroupHosts()
  })
})
