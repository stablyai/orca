import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, readBotHostListed, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { endSharedBotPendingOpen, readSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import {
  openBotHomeFromRequest,
  openFolderWorkspace,
  openWorkspaceOnHost
} from './plugin-view-host-actions'

// Each host's `bots.list` answer; a missing entry answers with no bots, and an Error rejects.
const botListRpc = vi.hoisted(() => {
  const calls: { hostId: string; method: string }[] = []
  return { answers: new Map<string, unknown>(), calls }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: { kind: string; environmentId?: string }, method: string) => {
    const hostId = target.kind === 'local' ? 'local' : `runtime:${target.environmentId}`
    botListRpc.calls.push({ hostId, method })
    if (method !== 'bots.list') {
      throw new Error('runtime unavailable')
    }
    const answer = botListRpc.answers.get(hostId)
    if (answer instanceof Error) {
      throw answer
    }
    return answer ?? { bots: [], threadReplies: false }
  }
}))

const REPO = 'repo-1'
const WORKTREE_A = `${REPO}::/work/a`
const WORKTREE_B = `${REPO}::/work/b`
const FOLDER = 'folder-f'

function seedVisitedWorktrees(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'terminal',
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({ id: WORKTREE_A, repoId: REPO, path: '/work/a' }),
        makeWorktree({ id: WORKTREE_B, repoId: REPO, path: '/work/b' })
      ]
    },
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER, folderPath: '/work/f' })]
  })
  for (const worktreeId of [WORKTREE_A, WORKTREE_B]) {
    useAppStore.getState().setActiveWorktree(worktreeId)
    useAppStore.getState().recordWorktreeVisit(worktreeId)
  }
}

function openFolder() {
  return openFolderWorkspace({
    kind: 'open-folder-workspace',
    requestId: 'request-1',
    folderWorkspaceId: FOLDER
  })
}

describe('openFolderWorkspace', () => {
  beforeEach(seedVisitedWorktrees)
  afterEach(() => publishBots([]))

  it('records the folder in back/forward history so Back returns to the previous workspace', () => {
    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.worktreeNavHistory.at(-1)).toBe(folderWorkspaceKey(FOLDER))

    opened.goBackWorktree()

    const back = useAppStore.getState()
    expect(back.activeWorktreeId).toBe(WORKTREE_B)
    expect(back.worktreeNavHistory[back.worktreeNavHistoryIndex]).toBe(WORKTREE_B)
  })

  it('fails the call when the folder path is blocked', async () => {
    vi.stubGlobal('window', {
      api: {
        folderWorkspaces: {
          getPathStatus: async () => ({ path: '/work/f', exists: false, reason: 'missing' })
        }
      }
    })
    try {
      await useAppStore
        .getState()
        .fetchFolderWorkspacePathStatus(
          { scope: 'folder-workspace', folderWorkspaceId: FOLDER },
          { runtimeEnvironmentId: null }
        )

      expect(openFolder()).toMatchObject({
        requestId: 'request-1',
        ok: false,
        code: 'action_failed'
      })
      expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("opens a bot's empty Home as the bot's page, without seeding a terminal", () => {
    publishBots([makeTestBot({ folderWorkspaceId: FOLDER })])

    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.unifiedTabsByWorktree[folderWorkspaceKey(FOLDER)] ?? []).toHaveLength(0)
  })
})

const REMOTE_HOST = 'runtime:homelab-backend-tailscale'
const OTHER_REMOTE_HOST = 'runtime:other-server'

describe('openWorkspaceOnHost', () => {
  beforeEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      runtimeEnvironments: [
        publicRuntimeEnvironment({ id: 'homelab-backend-tailscale', name: 'Homelab' })
      ],
      worktreesByRepo: {
        [REPO]: [
          makeWorktree({ id: WORKTREE_A, repoId: REPO, path: '/local/a', hostId: 'local' }),
          makeWorktree({
            id: WORKTREE_A,
            repoId: REPO,
            path: '/remote/a',
            hostId: REMOTE_HOST
          }),
          makeWorktree({ id: WORKTREE_B, repoId: REPO, path: '/remote/b', hostId: REMOTE_HOST })
        ]
      },
      folderWorkspaces: [
        makeFolderWorkspace({ id: FOLDER, folderPath: '/local/f', executionHostId: 'local' }),
        makeFolderWorkspace({
          id: FOLDER,
          folderPath: '/remote/f',
          executionHostId: REMOTE_HOST
        })
      ]
    })
  })
  afterEach(() => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([])
  })

  it('activates only the copy belonging to hostId when two hosts share a worktree or folder id', async () => {
    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-wt',
        workspaceId: WORKTREE_A,
        hostId: REMOTE_HOST
      })
    ).resolves.toEqual({ requestId: 'req-wt', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_A)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)

    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-folder',
        workspaceId: folderWorkspaceKey(FOLDER),
        hostId: REMOTE_HOST
      })
    ).resolves.toEqual({ requestId: 'req-folder', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)
  })

  it('distinguishes unknown hosts (host_not_found) from missing workspaces on a known host', async () => {
    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-unknown-host',
        workspaceId: WORKTREE_A,
        hostId: OTHER_REMOTE_HOST
      })
    ).resolves.toMatchObject({ requestId: 'req-unknown-host', ok: false, code: 'host_not_found' })

    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-missing-ws',
        workspaceId: 'missing-wt',
        hostId: REMOTE_HOST
      })
    ).resolves.toMatchObject({
      requestId: 'req-missing-ws',
      ok: false,
      code: 'workspace_not_found'
    })
  })

  it('never opens a workspace that exists only on another host when hostId names a known one', async () => {
    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-local-only',
        workspaceId: WORKTREE_B,
        hostId: 'local'
      })
    ).resolves.toMatchObject({
      requestId: 'req-local-only',
      ok: false,
      code: 'workspace_not_found'
    })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('stops at the deadline while validating a host-scoped workspace open', async () => {
    let clock = 1_000
    const confirmRequest = vi.fn(async () => {
      clock += 50
      return { active: true as const }
    })
    await expect(
      openWorkspaceOnHost(
        {
          kind: 'open-workspace',
          requestId: 'req-expired',
          workspaceId: WORKTREE_A,
          hostId: REMOTE_HOST,
          timeoutMs: 10
        },
        { confirmRequest, now: () => clock }
      )
    ).resolves.toMatchObject({ requestId: 'req-expired', ok: false, code: 'action_unavailable' })
    expect(confirmRequest).toHaveBeenCalledWith('req-expired')
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('does not open a host-scoped workspace after approval is revoked', async () => {
    await expect(
      openWorkspaceOnHost(
        {
          kind: 'open-workspace',
          requestId: 'req-revoked',
          workspaceId: WORKTREE_A,
          hostId: REMOTE_HOST,
          timeoutMs: 10_000
        },
        { confirmRequest: async () => ({ active: false, reason: 'revoked' }), now: () => 1_000 }
      )
    ).resolves.toMatchObject({ requestId: 'req-revoked', ok: false, code: 'action_unavailable' })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('awaits owner routing for a workspace on another window and preserves its host', async () => {
    const routed = Promise.withResolvers<{ ok: boolean }>()
    const select = vi.fn(() => routed.promise)
    vi.stubGlobal('window', { api: { ownership: { select } } })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf(REMOTE_HOST, WORKTREE_A)]: 'other-window' }
    })
    try {
      let settled = false
      const pending = openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-routed',
        workspaceId: WORKTREE_A,
        hostId: REMOTE_HOST
      }).then((reply) => {
        settled = true
        return reply
      })
      await vi.waitFor(() =>
        expect(select).toHaveBeenCalledWith(
          { hostId: REMOTE_HOST, workspaceKey: WORKTREE_A },
          { focus: true }
        )
      )
      expect(settled).toBe(false)
      routed.resolve({ ok: true })
      await expect(pending).resolves.toEqual({ requestId: 'req-routed', ok: true })
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('routes a bot folder owned by another window without reporting it missing', async () => {
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: FOLDER })],
      { threadReplies: false, webhooks: undefined },
      REMOTE_HOST
    )
    const select = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', { api: { ownership: { select } } })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {
        [workspaceIdentityOf(REMOTE_HOST, folderWorkspaceKey(FOLDER))]: 'other-window'
      }
    })
    try {
      await expect(
        openWorkspaceOnHost({
          kind: 'open-workspace',
          requestId: 'req-bot-folder',
          workspaceId: folderWorkspaceKey(FOLDER),
          hostId: REMOTE_HOST
        })
      ).resolves.toEqual({ requestId: 'req-bot-folder', ok: true })
      expect(select).toHaveBeenCalledWith(
        { hostId: REMOTE_HOST, workspaceKey: folderWorkspaceKey(FOLDER) },
        { focus: true }
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('maps owner-window activation refusals instead of reporting the workspace opened', async () => {
  const select = vi.fn().mockResolvedValue({ ok: false, reason: 'path-blocked' })
  vi.stubGlobal('window', { api: { ownership: { select } } })
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: { [workspaceIdentityOf(REMOTE_HOST, WORKTREE_A)]: 'other-window' }
  })
  try {
    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-blocked-owner',
        workspaceId: WORKTREE_A,
        hostId: REMOTE_HOST
      })
    ).resolves.toMatchObject({
      requestId: 'req-blocked-owner',
      ok: false,
      code: 'action_failed'
    })

    select.mockResolvedValue({ ok: false, reason: 'workspace-missing' })
    await expect(
      openWorkspaceOnHost({
        kind: 'open-workspace',
        requestId: 'req-missing-owner',
        workspaceId: WORKTREE_A,
        hostId: REMOTE_HOST
      })
    ).resolves.toMatchObject({
      requestId: 'req-missing-owner',
      ok: false,
      code: 'workspace_not_found'
    })
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('openBotHomeFromRequest', () => {
  beforeEach(() => {
    botListRpc.answers.clear()
    botListRpc.calls.length = 0
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'bot-home-remote',
          folderPath: '/srv/bots/home',
          executionHostId: REMOTE_HOST
        })
      ]
    })
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' },
        { hostId: OTHER_REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
  })
  afterEach(() => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([])
    endSharedBotPendingOpen()
  })

  it('refuses ambiguous bot ids across hosts without hostId, and opens the named host when given', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-remote' })],
      { threadReplies: false, webhooks: undefined },
      REMOTE_HOST
    )

    await expect(
      openBotHomeFromRequest({ kind: 'open-bot', requestId: 'req-ambig', botId: 'bot-1' })
    ).resolves.toMatchObject({ requestId: 'req-ambig', ok: false, code: 'ambiguous_bot' })

    await expect(
      openBotHomeFromRequest({
        kind: 'open-bot',
        requestId: 'req-paired',
        botId: 'bot-1',
        hostId: REMOTE_HOST
      })
    ).resolves.toEqual({ requestId: 'req-paired', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey('bot-home-remote'))
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)
  })

  it('reads a pending host catalog before accepting a lone local match without hostId', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    botListRpc.answers.set(REMOTE_HOST, {
      bots: [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-remote' })],
      threadReplies: false,
      webhooks: undefined
    })

    await expect(
      openBotHomeFromRequest({ kind: 'open-bot', requestId: 'req-pending', botId: 'bot-1' })
    ).resolves.toMatchObject({ requestId: 'req-pending', ok: false, code: 'ambiguous_bot' })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('fails without hostId when a listed host catalog cannot be read, instead of opening the local bot', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    botListRpc.answers.set(REMOTE_HOST, new Error('runtime offline'))

    await expect(
      openBotHomeFromRequest({ kind: 'open-bot', requestId: 'req-unreadable', botId: 'bot-1' })
    ).resolves.toMatchObject({ requestId: 'req-unreadable', ok: false, code: 'action_failed' })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('reports host_not_found for an unlisted host', async () => {
    await expect(
      openBotHomeFromRequest({
        kind: 'open-bot',
        requestId: 'req-no-host',
        botId: 'bot-1',
        hostId: 'runtime:disconnected'
      })
    ).resolves.toMatchObject({ requestId: 'req-no-host', ok: false, code: 'host_not_found' })
  })

  it('stops at the deadline while a pending catalog is still reading, and never opens the bot', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    let releaseCatalog!: (answer: unknown) => void
    botListRpc.answers.set(
      REMOTE_HOST,
      new Promise((resolve) => {
        releaseCatalog = resolve
      })
    )
    botListRpc.answers.set(OTHER_REMOTE_HOST, { bots: [], threadReplies: false })

    await expect(
      openBotHomeFromRequest(
        { kind: 'open-bot', requestId: 'req-deadline', botId: 'bot-1', timeoutMs: 15 },
        { confirmRequest: async () => ({ active: true }) }
      )
    ).resolves.toMatchObject({
      requestId: 'req-deadline',
      ok: false,
      code: 'action_unavailable'
    })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(botListRpc.calls.map((call) => call.method)).not.toContain('bots.chat.open')

    // A late catalog answer must not retry the open or navigate on its own.
    releaseCatalog({ bots: [], threadReplies: false })
    await vi.waitFor(() => expect(readBotHostListed(REMOTE_HOST)).toBe(true))
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(botListRpc.calls.map((call) => call.method)).not.toContain('bots.chat.open')
  })

  it('fails without navigating or opening a chat when approval is revoked while catalogs read', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    botListRpc.answers.set(REMOTE_HOST, { bots: [], threadReplies: false })
    const confirmRequest = vi.fn(async () => ({
      active: false as const,
      reason: 'revoked' as const
    }))

    await expect(
      openBotHomeFromRequest(
        { kind: 'open-bot', requestId: 'req-revoked', botId: 'bot-1', timeoutMs: 10_000 },
        { confirmRequest }
      )
    ).resolves.toMatchObject({
      requestId: 'req-revoked',
      ok: false,
      code: 'action_unavailable'
    })
    expect(confirmRequest).toHaveBeenCalledWith('req-revoked')
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(botListRpc.calls.map((call) => call.method)).not.toContain('bots.chat.open')
  })

  it('still opens a listed bot when approval stays valid and the catalogs read quickly', async () => {
    useAppStore.setState({
      folderWorkspaces: [
        makeFolderWorkspace({ id: 'bot-home-local', folderPath: '/local/bots/home' })
      ]
    })
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    botListRpc.answers.set(REMOTE_HOST, { bots: [], threadReplies: false })
    botListRpc.answers.set(OTHER_REMOTE_HOST, { bots: [], threadReplies: false })

    await expect(
      openBotHomeFromRequest(
        { kind: 'open-bot', requestId: 'req-open', botId: 'bot-1', timeoutMs: 5_000 },
        {
          confirmRequest: async () => ({ active: true }),
          now: () => 1_000
        }
      )
    ).resolves.toEqual({ requestId: 'req-open', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey('bot-home-local'))
  })

  it('fails a shared bot still connecting instead of scheduling its deferred open', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'accepted-share-share-1' })],
      { threadReplies: false, webhooks: undefined },
      REMOTE_HOST
    )

    await expect(
      openBotHomeFromRequest({
        kind: 'open-bot',
        requestId: 'req-share',
        botId: 'bot-1',
        hostId: REMOTE_HOST
      })
    ).resolves.toMatchObject({
      requestId: 'req-share',
      ok: false,
      code: 'action_unavailable'
    })
    expect(readSharedBotPendingOpen()).toBeNull()
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(botListRpc.calls.map((call) => call.method)).not.toContain('bots.chat.open')
  })

  it('keeps the workspace the user picked while the confirmation was pending', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    let confirmations = 0
    const confirmRequest = vi.fn(async () => {
      confirmations += 1
      // The user goes elsewhere while the confirmation guarding the Home is in flight.
      if (confirmations === 4) {
        useAppStore.setState({
          activeWorktreeId: WORKTREE_A,
          folderWorkspaces: [
            makeFolderWorkspace({ id: 'bot-home-local', folderPath: '/local/bots/home' })
          ]
        })
      }
      return { active: true }
    })

    await expect(
      openBotHomeFromRequest(
        {
          kind: 'open-bot',
          requestId: 'req-picked',
          botId: 'bot-1',
          hostId: 'local',
          timeoutMs: 10_000
        },
        { confirmRequest, now: () => 1_000 }
      )
    ).resolves.toMatchObject({ requestId: 'req-picked', ok: false })
    expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_A)
  })

  it('resolves the current host listing after pending catalogs read when a new host joins', async () => {
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    let releaseCatalog!: (answer: unknown) => void
    botListRpc.answers.set(
      REMOTE_HOST,
      new Promise((resolve) => {
        releaseCatalog = resolve
      })
    )

    const pending = openBotHomeFromRequest(
      { kind: 'open-bot', requestId: 'req-joined', botId: 'bot-1', timeoutMs: 10_000 },
      { confirmRequest: async () => ({ active: true }), now: () => 1_000 }
    )
    await vi.waitFor(() =>
      expect(botListRpc.calls.some((call) => call.hostId === REMOTE_HOST)).toBe(true)
    )
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' },
        { hostId: OTHER_REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-other' })],
      { threadReplies: false, webhooks: undefined },
      OTHER_REMOTE_HOST
    )
    releaseCatalog({ bots: [], threadReplies: false })

    await expect(pending).resolves.toMatchObject({
      requestId: 'req-joined',
      ok: false,
      code: 'ambiguous_bot'
    })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('revalidates the sole hostless match after the confirmation wait', async () => {
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    botListRpc.answers.set(REMOTE_HOST, { bots: [], threadReplies: false })
    botListRpc.answers.set(OTHER_REMOTE_HOST, { bots: [], threadReplies: false })
    const confirmation = Promise.withResolvers<{ active: true }>()
    const confirmRequest = vi.fn(() => confirmation.promise)
    const pending = openBotHomeFromRequest(
      { kind: 'open-bot', requestId: 'req-confirm', botId: 'bot-1', timeoutMs: 10_000 },
      { confirmRequest, now: () => 1_000 }
    )
    await vi.waitFor(() => expect(confirmRequest).toHaveBeenCalled())
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-other' })],
      { threadReplies: false, webhooks: undefined },
      OTHER_REMOTE_HOST
    )
    confirmation.resolve({ active: true })

    await expect(pending).resolves.toMatchObject({
      requestId: 'req-confirm',
      ok: false,
      code: 'ambiguous_bot'
    })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('keeps an explicit hostId selection independent of other hosts joining', async () => {
    useAppStore.setState({
      folderWorkspaces: [
        makeFolderWorkspace({ id: 'bot-home-local', folderPath: '/local/bots/home' })
      ]
    })
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-local' })],
      { threadReplies: false, webhooks: undefined },
      'local'
    )
    botListRpc.answers.set(REMOTE_HOST, { bots: [], threadReplies: false })
    botListRpc.answers.set(OTHER_REMOTE_HOST, { bots: [], threadReplies: false })
    const confirmation = Promise.withResolvers<{ active: true }>()
    let confirmed = false
    const confirmRequest = vi.fn(() => {
      if (!confirmed) {
        confirmed = true
        return confirmation.promise
      }
      return Promise.resolve({ active: true as const })
    })
    const pending = openBotHomeFromRequest(
      {
        kind: 'open-bot',
        requestId: 'req-explicit',
        botId: 'bot-1',
        hostId: 'local',
        timeoutMs: 10_000
      },
      { confirmRequest, now: () => 1_000 }
    )
    await vi.waitFor(() => expect(confirmRequest).toHaveBeenCalled())
    publishBots(
      [makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home-other' })],
      { threadReplies: false, webhooks: undefined },
      OTHER_REMOTE_HOST
    )
    confirmation.resolve({ active: true })

    await expect(pending).resolves.toEqual({ requestId: 'req-explicit', ok: true })
    expect(useAppStore.getState().activeWorktreeId).toBe(folderWorkspaceKey('bot-home-local'))
  })
})
