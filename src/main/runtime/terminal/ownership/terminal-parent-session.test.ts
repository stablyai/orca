import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeCapturedStructuredSession } from '../../agent-session/lifecycle/structured-session-captured-close'
import { TerminalCreateParams } from '../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { TerminalListParams } from '../../../../shared/rpc-contract/terminal/terminal-handle-params'
import { CreateTerminalTabCommand } from '../../../../shared/rpc-contract/workspace-layout/workspace-layout-terminal-tab-params'
import {
  beginParentSessionCloseFence,
  beginParentSessionCloseForSession,
  captureParentSessionAdmissionEpoch,
  enforceParentSessionAdmissionFence,
  expandParentSessionLineageIds,
  isParentSessionClosedSinceAdmission,
  resetTerminalParentSessionFenceForTests
} from './terminal-parent-session-fence'
import {
  collectParentSessionBoundCleanupTargets,
  executeParentSessionBoundClose
} from './terminal-parent-session-cleanup'
import {
  finalizeTerminalCreateParentSession,
  hydratePtyParentSession,
  inheritParentSessionFromSource,
  readTerminalParentSessionFields,
  rememberPendingDesktopParentSession
} from './terminal-parent-session'
import { revealCreatedTerminal } from '../launch/terminal-create-reveal'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import {
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { workspaceLayoutFromPublished } from '../../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { terminalTabSchema } from '../../../../shared/workspace-session/workspace-session-tab-schemas'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

const SESSION_ROOT = '11111111-1111-4111-8111-111111111111'
const SESSION_CLEARED = '22222222-2222-4222-8222-222222222222'

describe('terminal parent-session invariants', () => {
  afterEach(() => {
    resetTerminalParentSessionFenceForTests()
  })

  it('normalizes bare and orca_session_id-prefixed parentSessionId and rejects invalid values', () => {
    expect(
      TerminalCreateParams.parse({ parentSessionId: `orca_session_id:${SESSION_ROOT}` })
        .parentSessionId
    ).toBe(SESSION_ROOT)
    expect(TerminalListParams.parse({ parentSessionId: SESSION_ROOT }).parentSessionId).toBe(
      SESSION_ROOT
    )
    const parsedLayoutCmd = CreateTerminalTabCommand.parse({
      type: 'createTerminalTab',
      workspace: WS,
      tabId: '11111111-1111-4111-8111-111111111113',
      leafId: '11111111-1111-4111-8111-111111111112',
      creation: { parentSessionId: `orca_session_id:${SESSION_ROOT}` }
    })
    expect(parsedLayoutCmd.creation?.parentSessionId).toBe(SESSION_ROOT)
    expect(() => TerminalCreateParams.parse({ parentSessionId: 'term_abc123' })).toThrow()
    expect(() =>
      TerminalCreateParams.parse({ parentSessionId: SESSION_ROOT, tabId: 'tab-existing' })
    ).toThrow(/parentSessionId cannot be combined/)
    expect(() =>
      TerminalCreateParams.parse({ parentSessionId: SESSION_ROOT, leafId: 'leaf-existing' })
    ).toThrow(/parentSessionId cannot be combined/)
    expect(() =>
      TerminalCreateParams.parse({ parentSessionId: SESSION_ROOT, windowTab: true })
    ).toThrow(/parentSessionId cannot be combined/)
    expect(() => TerminalListParams.parse({ parentSessionId: 'bad id!' })).toThrow()
    expect(() => TerminalListParams.parse({ parentSessionId: 'orca_session_id:short' })).toThrow()
  })

  it('expands /clear lineage (including deleted successors) and ref-counts overlapping close fences', async () => {
    const records = [
      {
        sessionId: SESSION_ROOT,
        conversationCommand: {
          command: 'clear' as const,
          phase: 'committed' as const,
          replacementSessionId: SESSION_CLEARED
        }
      }
    ]
    const expandedFromRoot = expandParentSessionLineageIds([SESSION_ROOT], {
      listRecords: () => records
    })
    expect([...expandedFromRoot].sort()).toEqual([SESSION_ROOT, SESSION_CLEARED].sort())
    const expandedFromSuccessor = expandParentSessionLineageIds([SESSION_CLEARED], {
      listRecords: () => records
    })
    expect([...expandedFromSuccessor].sort()).toEqual([SESSION_ROOT, SESSION_CLEARED].sort())

    const epoch = captureParentSessionAdmissionEpoch(SESSION_ROOT)
    expect(isParentSessionClosedSinceAdmission(SESSION_ROOT, epoch)).toBe(false)

    const first = beginParentSessionCloseFence(expandedFromSuccessor)
    const second = beginParentSessionCloseFence(expandedFromSuccessor)
    first.release()
    expect(() => captureParentSessionAdmissionEpoch(SESSION_ROOT)).toThrow()
    expect(isParentSessionClosedSinceAdmission(SESSION_ROOT, epoch)).toBe(true)

    second.markClosed()
    second.release()
    expect(isParentSessionClosedSinceAdmission(SESSION_ROOT, epoch)).toBe(true)

    await expect(
      enforceParentSessionAdmissionFence(
        {
          closeParentSessionBoundTerminal: async () => ({
            closed: false,
            refusalReason: 'pinned'
          })
        },
        { parentSessionId: SESSION_ROOT, admissionEpoch: epoch },
        false,
        { handle: 'term_1', worktreeId: '', tabId: 'tab-1' }
      )
    ).rejects.toThrow(/did not complete \(pinned\)/)

    const unconfirmed = await executeParentSessionBoundClose(
      { handle: 'term_1', worktreeId: '', tabId: 'tab-1', orphaned: false, ptyId: 'pty-1' },
      {
        closeTerminal: async () => ({
          ptyKilled: false,
          ptyStopVerdict: 'unverifiable',
          ptyStopReason: 'host-unreachable'
        }),
        closeTerminalTab: async () => ({ ptyKilled: true }),
        getLivePtyForHandle: () => null,
        closeMobileSessionTab: async () => ({}),
        removeTeamForLeaderHandle: () => {}
      }
    )
    expect(unconfirmed).toEqual({ closed: false, refusalReason: 'host-unreachable' })

    let revealedPayload: Record<string, unknown> | null = null
    await revealCreatedTerminal({
      notifier: {
        revealTerminalSession: (_ws, payload) => {
          revealedPayload = payload
        }
      },
      workspace: { id: WS, path: '/tmp/ws' },
      ptyId: 'pty-existing',
      handle: 'term_existing',
      cwd: '/tmp/ws',
      launchOpts: {
        parentSessionId: SESSION_CLEARED,
        parentSessionTitle: 'Requested New Owner',
        parentSessionKeepOpen: true
      },
      effectiveLaunchConfig: undefined,
      launchToken: undefined,
      adoptedStablePane: true,
      adoptedParentSession: {
        parentSessionId: SESSION_ROOT,
        parentSessionTitle: 'Original Owner'
      },
      presentation: 'focused',
      opts: {},
      tabId: 'tab-1',
      leafId: 'leaf-1'
    })
    expect(revealedPayload).toMatchObject({
      parentSessionId: SESSION_ROOT,
      parentSessionTitle: 'Original Owner'
    })
    expect(revealedPayload).not.toHaveProperty('parentSessionKeepOpen')

    const finalizedReattach = await finalizeTerminalCreateParentSession(
      {},
      { parentSessionId: SESSION_CLEARED, parentSessionTitle: 'Caller', admissionEpoch: 0 },
      false,
      {
        isReattach: true,
        handle: 'term_existing',
        worktreeId: WS,
        tabId: 'tab-1',
        parentSessionId: SESSION_ROOT,
        parentSessionTitle: 'Saved Snapshot Title'
      }
    )
    expect(finalizedReattach.parentSessionId).toBe(SESSION_ROOT)
    expect(finalizedReattach.parentSessionTitle).toBe('Saved Snapshot Title')

    const openSuccessorStore = {
      listRecords: () => [
        {
          sessionId: SESSION_ROOT,
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId: SESSION_CLEARED
          }
        },
        { sessionId: SESSION_CLEARED }
      ],
      isSessionTabRetired: (id: string) => id === SESSION_ROOT
    }
    expect(beginParentSessionCloseForSession(SESSION_ROOT, true, openSuccessorStore)).toBeNull()
    const successorClose = beginParentSessionCloseForSession(
      SESSION_CLEARED,
      true,
      openSuccessorStore
    )
    expect(successorClose?.sessionIds).toEqual(new Set([SESSION_ROOT, SESSION_CLEARED]))
    successorClose?.release()

    rememberPendingDesktopParentSession('tab-desk', {
      parentSessionId: SESSION_ROOT,
      parentSessionTitle: 'Desktop Chat',
      parentSessionKeepOpen: true
    })
    const desktopPty: {
      parentSessionId?: string
      parentSessionTitle?: string
      parentSessionKeepOpen?: true
    } = {}
    hydratePtyParentSession(desktopPty, null, WS, 'tab-desk')
    expect(desktopPty).toEqual({
      parentSessionId: SESSION_ROOT,
      parentSessionTitle: 'Desktop Chat',
      parentSessionKeepOpen: true
    })
    const splitPty: {
      parentSessionId?: string
      parentSessionTitle?: string
      parentSessionKeepOpen?: true
    } = {}
    inheritParentSessionFromSource(splitPty, desktopPty, null, WS, 'tab-desk')
    expect(splitPty).toEqual(desktopPty)
  })

  it('collects live, orphaned, and saved-only bound targets while skipping --keep-open and pinned tabs', () => {
    const savedSession = {
      tabsByWorktree: {
        [WS]: [
          {
            id: 'tab-bound',
            ptyId: 'pty-1',
            worktreeId: WS,
            title: 'Watcher',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            parentSessionId: SESSION_ROOT,
            parentSessionTitle: 'Land PR #42'
          },
          {
            id: 'tab-pinned',
            ptyId: 'pty-4',
            worktreeId: WS,
            title: 'Pinned Watcher',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 2,
            isPinned: true,
            parentSessionId: SESSION_ROOT
          },
          {
            id: 'tab-saved-only',
            ptyId: null,
            worktreeId: WS,
            title: 'Saved Unmounted Watcher',
            customTitle: null,
            color: null,
            sortOrder: 2,
            createdAt: 3,
            parentSessionId: SESSION_ROOT
          },
          {
            id: 'tab-saved-kept',
            ptyId: null,
            worktreeId: WS,
            title: 'Saved Kept Watcher',
            customTitle: null,
            color: null,
            sortOrder: 3,
            createdAt: 4,
            parentSessionId: SESSION_ROOT,
            parentSessionKeepOpen: true as const
          }
        ]
      }
    }
    const targets = collectParentSessionBoundCleanupTargets(new Set([SESSION_ROOT]), {
      leaves: [
        { worktreeId: WS, tabId: 'tab-bound', leafId: 'leaf-1', ptyId: 'pty-1' },
        { worktreeId: WS, tabId: 'tab-bound', leafId: 'leaf-2', ptyId: 'pty-2' },
        { worktreeId: WS, tabId: 'tab-kept', leafId: 'leaf-3', ptyId: 'pty-3' },
        { worktreeId: WS, tabId: 'tab-pinned', leafId: 'leaf-4', ptyId: 'pty-4' }
      ],
      ptysById: new Map([
        [
          'pty-1',
          { ptyId: 'pty-1', worktreeId: WS, connected: true, parentSessionId: SESSION_ROOT }
        ],
        [
          'pty-3',
          {
            ptyId: 'pty-3',
            worktreeId: WS,
            connected: true,
            parentSessionId: SESSION_ROOT,
            parentSessionKeepOpen: true as const
          }
        ],
        [
          'pty-orphan',
          { ptyId: 'pty-orphan', worktreeId: WS, connected: true, parentSessionId: SESSION_ROOT }
        ]
      ]),
      topology: { graphSequence: 1, ptyIdHoldingPane: () => undefined },
      paneOfPty: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
      getWorkspaceSessionForWorktree: () => savedSession,
      workspaceSessions: [savedSession],
      issuePtyHandle: (pty) => `handle:${pty.ptyId}`,
      issueLeafHandle: (leaf) => `handle:${leaf.leafId}`
    })

    expect(targets).toEqual([
      {
        handle: 'handle:pty-1',
        worktreeId: WS,
        tabId: 'tab-bound',
        orphaned: false,
        ptyId: 'pty-1'
      },
      {
        handle: 'handle:pty-orphan',
        worktreeId: WS,
        tabId: null,
        orphaned: true,
        ptyId: 'pty-orphan'
      },
      {
        handle: 'tab-saved-only',
        worktreeId: WS,
        tabId: 'tab-saved-only',
        orphaned: false,
        savedOnly: true,
        ptyId: null
      }
    ])

    expect(
      readTerminalParentSessionFields({
        pty: null,
        session: {
          tabsByWorktree: {
            [WS]: [
              {
                id: 'tab-bound',
                ptyId: null,
                worktreeId: WS,
                title: 'Watcher',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: 1,
                parentSessionId: SESSION_ROOT,
                parentSessionTitle: 'Land PR #42'
              }
            ]
          }
        },
        worktreeId: WS,
        tabId: 'tab-bound'
      })
    ).toEqual({ parentSessionId: SESSION_ROOT, parentSessionTitle: 'Land PR #42' })
  })

  it('preserves parentSessionId, parentSessionTitle, and parentSessionKeepOpen through split detach, schema parse, save, load, and publication', () => {
    const context = testContext()
    const created = applyLayoutCommand(
      build(context, []).model,
      {
        type: 'createTerminalTab',
        workspace: WS,
        creation: {
          parentSessionId: SESSION_ROOT,
          parentSessionTitle: 'Land PR #42',
          parentSessionKeepOpen: true
        }
      },
      context
    )
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const tabId = created.result.tabId!
    const leafId = created.result.leafId!
    const split = applyLayoutCommand(
      created.model,
      { type: 'splitPane', workspace: WS, tabId, leafId, direction: 'vertical' },
      context
    )
    expect(split.ok).toBe(true)
    if (!split.ok) {
      return
    }
    const detached = applyLayoutCommand(
      split.model,
      { type: 'movePaneToNewTab', workspace: WS, tabId, leafId: split.result.leafId! },
      context
    )
    expect(detached.ok).toBe(true)
    if (!detached.ok) {
      return
    }
    const detachedTabId = detached.result.tabId!

    const published = publishWorkspaceLayout(
      detached.model.workspaces[WS]!,
      LOCAL_EXECUTION_HOST_ID
    )
    const rebuilt = workspaceLayoutFromPublished(published)
    const publishedDetached = rebuilt.tabs.find((tab) => tab.id === detachedTabId)
    expect(
      publishedDetached?.kind === 'terminal' ? publishedDetached.terminal : null
    ).toMatchObject({
      parentSessionId: SESSION_ROOT,
      parentSessionTitle: 'Land PR #42',
      parentSessionKeepOpen: true
    })

    const saved = saveWorkspaceLayout({
      layout: detached.model,
      desktopView: {
        activeRepoId: null,
        activeWorktreeId: WS,
        activeTabId: null,
        activeGroupIdByWorktree: {},
        groups: {},
        panes: {},
        lastFocusedAt: {},
        editorDrafts: {}
      },
      facts: {
        tabLabels: {},
        terminalRows: {},
        scrollback: {},
        browserTabs: {}
      },
      carried: {
        unownedTerminalLayouts: {},
        unplacedSleepingRecords: {},
        unplacedIncarnations: {},
        unplacedClosedTabs: {}
      }
    })
    const savedDetached = saved.tabsByWorktree[WS]?.find((row) => row.id === detachedTabId)
    expect(terminalTabSchema.parse(savedDetached)).toMatchObject({
      parentSessionId: SESSION_ROOT,
      parentSessionTitle: 'Land PR #42',
      parentSessionKeepOpen: true
    })

    const reloaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, saved, {
      mintId: () => 'minted-tab',
      mintLeafId: () => 'minted-leaf'
    })
    const reloadedDetached = reloaded.layout.workspaces[WS]?.tabs.find(
      (tab) => tab.id === detachedTabId
    )
    expect(reloadedDetached?.kind === 'terminal' ? reloadedDetached.terminal : null).toMatchObject({
      parentSessionId: SESSION_ROOT,
      parentSessionTitle: 'Land PR #42',
      parentSessionKeepOpen: true
    })
  })

  it('preserves the original host.close error when bound-terminal target listing also throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const hostCloseError = new Error('journal close failed')
      const listTargets = vi.fn(() => {
        throw new Error('cleanup target listing failed')
      })
      const closeBound = vi.fn(async () => ({ closed: true }))
      const epochBefore = captureParentSessionAdmissionEpoch(SESSION_ROOT)

      await expect(
        closeCapturedStructuredSession(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with surface=null, closeCapturedStructuredSession only invokes host.close.
          {
            close: async () => {
              throw hostCloseError
            }
          } as never,
          SESSION_ROOT,
          'user-close',
          null,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with surface=null, closeCapturedStructuredSession only invokes parent-session cleanup hooks on runtime.
          {
            listParentSessionBoundCleanupTargets: listTargets,
            closeParentSessionBoundTerminal: closeBound
          } as never
        )
      ).rejects.toBe(hostCloseError)

      expect(listTargets).toHaveBeenCalledTimes(1)
      expect(closeBound).not.toHaveBeenCalled()
      expect(isParentSessionClosedSinceAdmission(SESSION_ROOT, epochBefore)).toBe(true)
      // Fence must be released so subsequent admission checks do not stay permanently blocked.
      expect(() => captureParentSessionAdmissionEpoch(SESSION_ROOT)).not.toThrow()
    } finally {
      warnSpy.mockRestore()
    }
  })
})
