import { describe, expect, it } from 'vitest'
import { formatTerminalSelectionComments } from './terminal-selection-comment-format'
import {
  computeComposerPosition,
  computeVisibleCommentMarkers,
  TERMINAL_SELECTION_COMPOSER_MAX_SIZE
} from './terminal-selection-comment-geometry'
import {
  createInitialPromptPresenceState,
  hasPromptPresence,
  isTerminalEnterInputTarget,
  shouldAbortPendingCommentSubmitAfterPaste,
  updatePromptPresence
} from './terminal-selection-comment-policy'
import {
  createTerminalSelectionCommentRuntime,
  type AnchorMarkerLike,
  type AnchorTerminalLike
} from './terminal-selection-comment-runtime'
import { createTerminalSelectionCommentStore } from './terminal-selection-comment-store'
import { submitTerminalSelectionComments } from './terminal-selection-comment-submit'

function createFakeMarker(initialLine: number): AnchorMarkerLike & {
  setLine: (nextLine: number) => void
  expire: () => void
  disposeCount: number
} {
  let line = initialLine
  let disposed = false
  let disposeCount = 0
  const listeners = new Set<() => void>()
  return {
    get line() {
      return line
    },
    get isDisposed() {
      return disposed
    },
    get disposeCount() {
      return disposeCount
    },
    setLine(nextLine: number) {
      line = nextLine
    },
    expire() {
      line = -1
      if (!disposed) {
        disposed = true
        for (const listener of Array.from(listeners)) {
          listener()
        }
      }
    },
    dispose() {
      disposeCount += 1
      if (!disposed) {
        disposed = true
        for (const listener of Array.from(listeners)) {
          listener()
        }
      }
    },
    onDispose(listener: () => void) {
      listeners.add(listener)
      return {
        dispose: () => {
          listeners.delete(listener)
        }
      }
    }
  }
}

function createFakeAnchorTerminal(baseY: number, cursorY: number) {
  const createdMarkers: ReturnType<typeof createFakeMarker>[] = []
  const terminal: AnchorTerminalLike = {
    buffer: {
      active: {
        type: 'normal',
        baseY,
        cursorY
      }
    },
    registerMarker(cursorYOffset = 0) {
      const marker = createFakeMarker(baseY + cursorY + cursorYOffset)
      createdMarkers.push(marker)
      return marker
    }
  }
  return { terminal, createdMarkers }
}

describe('Enter target restriction (#1 / r5107748604)', () => {
  it('allows Enter only from terminal input targets and ignores buttons inside comment UI or outside xterm', () => {
    const createMockElement = (opts: {
      tagName: string
      inCommentUi?: boolean
      inTerminal?: boolean
      isXtermHelper?: boolean
      role?: string
    }) => {
      const element = {
        tagName: opts.tagName.toUpperCase(),
        classList: {
          contains: (name: string) =>
            Boolean(opts.isXtermHelper && name === 'xterm-helper-textarea')
        },
        closest: (selector: string) => {
          if (selector === '[data-terminal-selection-comments-ui]') {
            return opts.inCommentUi ? element : null
          }
          if (
            selector.includes('button') &&
            (opts.tagName.toLowerCase() === 'button' || opts.role === 'button')
          ) {
            return element
          }
          return null
        }
      }
      return element
    }

    const xtermTextarea = createMockElement({
      tagName: 'textarea',
      inTerminal: true,
      isXtermHelper: true
    })
    const xtermRoot = {
      contains: (node: unknown) => node === xtermTextarea || node === xtermRoot
    }
    const deleteButton = createMockElement({ tagName: 'button', inCommentUi: true })
    const trayToggle = createMockElement({ tagName: 'button', inCommentUi: true })
    const overlayButton = createMockElement({ tagName: 'button', inTerminal: false })

    expect(isTerminalEnterInputTarget(xtermTextarea, xtermRoot)).toBe(true)
    expect(isTerminalEnterInputTarget(xtermRoot, xtermRoot)).toBe(true)
    expect(isTerminalEnterInputTarget(deleteButton, xtermRoot)).toBe(false)
    expect(isTerminalEnterInputTarget(trayToggle, xtermRoot)).toBe(false)
    expect(isTerminalEnterInputTarget(overlayButton, xtermRoot)).toBe(false)
    expect(isTerminalEnterInputTarget(null, xtermRoot)).toBe(false)
  })
})

describe('Non-truncating prompt presence & bracketed paste (#2, #3 / r5107748567, r5107748574)', () => {
  it('tracks remaining prompt length beyond 128 characters across backspaces', () => {
    let state = createInitialPromptPresenceState()
    state = updatePromptPresence(state, 'x'.repeat(200))
    expect(state.charCount).toBe(200)
    expect(hasPromptPresence(state)).toBe(true)

    state = updatePromptPresence(state, '\x7f'.repeat(128))
    expect(state.charCount).toBe(72)
    expect(hasPromptPresence(state)).toBe(true)

    state = updatePromptPresence(state, '\x7f'.repeat(72))
    expect(state.charCount).toBe(0)
    expect(hasPromptPresence(state)).toBe(false)
  })

  it('tracks bracketed paste payloads while still ignoring navigation escape sequences', () => {
    let state = createInitialPromptPresenceState()
    state = updatePromptPresence(state, '\x1b[A')
    state = updatePromptPresence(state, '\x1b[D')
    state = updatePromptPresence(state, '\x1bOA')
    expect(hasPromptPresence(state)).toBe(false)

    state = updatePromptPresence(state, '\x1b[200~Investigate\x1b[201~')
    expect(hasPromptPresence(state)).toBe(true)
    expect(
      formatTerminalSelectionComments([{ quote: 'Retrying', comment: 'Why retry?' }], {
        appendToExistingPrompt: hasPromptPresence(state)
      })
    ).toBe('\n\n> Retrying\nWhy retry?')

    // Multi-chunk bracketed paste also tracks prompt content cleanly.
    let chunked = createInitialPromptPresenceState()
    chunked = updatePromptPresence(chunked, '\x1b[200~Inv')
    chunked = updatePromptPresence(chunked, 'estigate\x1b[201~')
    expect(chunked.charCount).toBe(11)
    expect(hasPromptPresence(chunked)).toBe(true)

    // Submitting or cancelling resets prompt presence.
    expect(hasPromptPresence(updatePromptPresence(chunked, '\r'))).toBe(false)
    expect(hasPromptPresence(updatePromptPresence(chunked, '\x03'))).toBe(false)
    expect(hasPromptPresence(updatePromptPresence(chunked, '\x15'))).toBe(false)
  })
})

describe('Pane-scoped runtime across visibility unmounts (#4, #5 / r5107748591, r5107748630)', () => {
  it('preserves submission lock and prompt presence across tab hide/show and cleans up on pane disposal', () => {
    const runtime = createTerminalSelectionCommentRuntime()
    const paneKey = 'tab-1:leaf-1'

    // Submission lock survives unmount/remount until released.
    expect(runtime.tryAcquireSubmissionLock(paneKey)).toBe(true)
    expect(runtime.isSubmissionInFlight(paneKey)).toBe(true)
    expect(runtime.tryAcquireSubmissionLock(paneKey)).toBe(false)
    runtime.releaseSubmissionLock(paneKey)
    expect(runtime.isSubmissionInFlight(paneKey)).toBe(false)
    expect(runtime.tryAcquireSubmissionLock(paneKey)).toBe(true)

    // Prompt presence survives tab switch and clears only on reset or disposal.
    runtime.observeTerminalInput(paneKey, 'Explain this')
    expect(runtime.hasTypedPromptText(paneKey)).toBe(true)

    // Disposing cleans up all pane-scoped runtime state.
    runtime.disposeTerminal(paneKey)
    expect(runtime.isSubmissionInFlight(paneKey)).toBe(false)
    expect(runtime.hasTypedPromptText(paneKey)).toBe(false)
  })
})

describe('Live xterm anchors across draft commit, unmount, and expiration (#6, #7, #8)', () => {
  it('captures a live anchor at selection creation, tracks scrollback shifts through commit, and disposes empty drafts', () => {
    const runtime = createTerminalSelectionCommentRuntime()
    const { terminal, createdMarkers } = createFakeAnchorTerminal(100, 10)
    const paneKey = 'tab-1:leaf-1'

    runtime.captureDraftAnchor(paneKey, terminal, 100)
    expect(createdMarkers).toHaveLength(1)
    expect(runtime.readDraftAnchor(paneKey)).toEqual({ status: 'anchored', line: 100 })

    // Scrollback trims while the user is typing in the composer: line 100 moves to 90.
    createdMarkers[0].setLine(90)
    expect(runtime.readDraftAnchor(paneKey)).toEqual({ status: 'anchored', line: 90 })

    // Commit transfers ownership of the exact live marker to the saved comment.
    const promotedLine = runtime.promoteDraftAnchorToComment(paneKey, 'comment-1')
    expect(promotedLine).toBe(90)
    expect(runtime.readDraftAnchor(paneKey)).toBeUndefined()
    expect(runtime.readCommentAnchors(paneKey).get('comment-1')).toEqual({
      status: 'anchored',
      line: 90
    })

    // Opening and discarding an empty draft disposes its draft marker cleanly.
    runtime.captureDraftAnchor(paneKey, terminal, 105)
    expect(createdMarkers).toHaveLength(2)
    runtime.disposeDraftAnchor(paneKey)
    expect(createdMarkers[1].disposeCount).toBe(1)
    expect(runtime.readDraftAnchor(paneKey)).toBeUndefined()
  })

  it('keeps live comment anchors across visibility unmount and disposes on delete or pane close', () => {
    const runtime = createTerminalSelectionCommentRuntime()
    const { terminal, createdMarkers } = createFakeAnchorTerminal(100, 10)
    const paneKey = 'tab-1:leaf-1'

    runtime.captureDraftAnchor(paneKey, terminal, 100)
    createdMarkers[0].setLine(90)
    runtime.promoteDraftAnchorToComment(paneKey, 'c-1')

    runtime.captureDraftAnchor(paneKey, terminal, 104)
    runtime.promoteDraftAnchorToComment(paneKey, 'c-2')

    // Visibility-only unmount does not dispose live anchors; remount still sees line 90.
    expect(createdMarkers[0].isDisposed).toBe(false)
    expect(runtime.readCommentAnchors(paneKey).get('c-1')).toEqual({
      status: 'anchored',
      line: 90
    })

    // Deleting c-1 disposes only c-1's marker.
    runtime.disposeCommentAnchor(paneKey, 'c-1')
    expect(createdMarkers[0].disposeCount).toBe(1)
    expect(createdMarkers[1].disposeCount).toBe(0)

    // Pane disposal cleans up remaining markers.
    runtime.disposeTerminal(paneKey)
    expect(createdMarkers[1].disposeCount).toBe(1)
  })

  it('suppresses inline line indicators when an anchor expires instead of falling back to startLine', () => {
    const runtime = createTerminalSelectionCommentRuntime()
    const { terminal, createdMarkers } = createFakeAnchorTerminal(100, 10)
    const paneKey = 'tab-1:leaf-1'

    runtime.captureDraftAnchor(paneKey, terminal, 100)
    runtime.promoteDraftAnchorToComment(paneKey, 'c-expired')
    createdMarkers[0].expire()

    const anchors = runtime.readCommentAnchors(paneKey)
    expect(anchors.get('c-expired')).toEqual({ status: 'expired' })

    const visible = computeVisibleCommentMarkers({
      comments: [
        {
          id: 'c-expired',
          quote: 'Trimmed output',
          comment: 'Keep in tray only',
          startLine: 100,
          endLine: 100,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      viewportY: 95,
      rows: 20,
      screenRect: { left: 8, top: 20, width: 800, height: 400 },
      resolvedAnchors: anchors
    })
    expect(visible).toEqual([])
  })
})

describe('Submit guards, mobile lock, paste recovery, and versioned removal (#9, #10, #11, #12)', () => {
  const createStubPane = () => {
    const sentInputs: string[] = []
    const pane = {
      id: 1,
      leafId: 'leaf-1',
      stablePaneId: 'leaf-1',
      terminal: {
        modes: { bracketedPasteMode: true },
        options: { ignoreBracketedPasteMode: false },
        input: (data: string) => {
          sentInputs.push(data)
        },
        paste: (data: string) => {
          sentInputs.push(data)
        },
        focus: () => {}
      }
    }
    return {
      pane,
      sentInputs
    }
  }

  it('aborts post-paste Enter when agent exits foreground even with null providerSessionId (#9)', async () => {
    const { pane, sentInputs } = createStubPane()
    const pastedPayloads: string[] = []
    let agentForeground = true
    let submittedCalled = false

    const result = await submitTerminalSelectionComments({
      comments: [
        {
          id: 'c-1',
          quote: 'Error 500',
          comment: 'Check server log',
          startLine: 5,
          endLine: 5,
          createdAt: 10,
          updatedAt: 10
        }
      ],
      hasTypedTerminalPromptText: false,
      pane,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      getManager: () => null,
      getPaneTransports: () => new Map(),
      readGuardSnapshot: () => ({
        paneKey: 'tab-1:leaf-1',
        ptyId: 'pty-1',
        providerSessionId: null,
        paneMounted: true,
        isAgentForeground: agentForeground,
        isPtyLocked: false,
        agentWaitingOnPromptOrPermission: false,
        hasExternalModalOrOverlay: false
      }),
      onSubmitted: () => {
        submittedCalled = true
      },
      shouldFocusAfterSubmit: () => false,
      deps: {
        pastePayload: async (payload) => {
          pastedPayloads.push(payload)
          return true
        },
        waitForEnterDelay: async () => {
          agentForeground = false
        },
        isTargetStillMounted: () => true,
        recordInput: () => {}
      }
    })

    expect(result).toEqual({ status: 'aborted' })
    expect(pastedPayloads).toHaveLength(1)
    expect(sentInputs).toEqual([])
    expect(submittedCalled).toBe(false)
    expect(
      shouldAbortPendingCommentSubmitAfterPaste(
        {
          paneKey: 'tab-1:leaf-1',
          ptyId: 'pty-1',
          providerSessionId: null,
          paneMounted: true,
          isAgentForeground: true,
          isPtyLocked: false,
          agentWaitingOnPromptOrPermission: false,
          hasExternalModalOrOverlay: false
        },
        {
          paneKey: 'tab-1:leaf-1',
          ptyId: 'pty-1',
          providerSessionId: null,
          paneMounted: true,
          isAgentForeground: false,
          isPtyLocked: false,
          agentWaitingOnPromptOrPermission: false,
          hasExternalModalOrOverlay: false
        }
      )
    ).toBe(true)
  })

  it('aborts cleanly and keeps comments when mobile driver locks PTY before or during submit (#10)', async () => {
    const { pane, sentInputs } = createStubPane()
    const pastedPayloads: string[] = []
    let locked = true
    let submittedCount = 0

    const comment = {
      id: 'c-1',
      quote: 'Line 1',
      comment: 'Question 1',
      startLine: 1,
      endLine: 1,
      createdAt: 10,
      updatedAt: 10
    }

    // Locked before submission starts -> neither pastes nor sends Enter.
    const preLocked = await submitTerminalSelectionComments({
      comments: [comment],
      hasTypedTerminalPromptText: false,
      pane,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      getManager: () => null,
      getPaneTransports: () => new Map(),
      readGuardSnapshot: () => ({
        paneKey: 'tab-1:leaf-1',
        ptyId: 'pty-1',
        providerSessionId: 'sess-1',
        paneMounted: true,
        isAgentForeground: true,
        isPtyLocked: locked,
        agentWaitingOnPromptOrPermission: false,
        hasExternalModalOrOverlay: false
      }),
      onSubmitted: () => {
        submittedCount += 1
      },
      shouldFocusAfterSubmit: () => false,
      deps: {
        pastePayload: async (payload) => {
          pastedPayloads.push(payload)
          return true
        },
        waitForEnterDelay: async () => {},
        isTargetStillMounted: () => true,
        recordInput: () => {}
      }
    })
    expect(preLocked).toEqual({ status: 'aborted' })
    expect(pastedPayloads).toEqual([])
    expect(sentInputs).toEqual([])
    expect(submittedCount).toBe(0)

    // Becomes locked during ingest delay -> does not send Enter or clear comments.
    locked = false
    const midLocked = await submitTerminalSelectionComments({
      comments: [comment],
      hasTypedTerminalPromptText: false,
      pane,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      getManager: () => null,
      getPaneTransports: () => new Map(),
      readGuardSnapshot: () => ({
        paneKey: 'tab-1:leaf-1',
        ptyId: 'pty-1',
        providerSessionId: 'sess-1',
        paneMounted: true,
        isAgentForeground: true,
        isPtyLocked: locked,
        agentWaitingOnPromptOrPermission: false,
        hasExternalModalOrOverlay: false
      }),
      onSubmitted: () => {
        submittedCount += 1
      },
      shouldFocusAfterSubmit: () => false,
      deps: {
        pastePayload: async (payload) => {
          pastedPayloads.push(payload)
          return true
        },
        waitForEnterDelay: async () => {
          locked = true
        },
        isTargetStillMounted: () => true,
        recordInput: () => {}
      }
    })
    expect(midLocked).toEqual({ status: 'aborted' })
    expect(pastedPayloads).toHaveLength(1)
    expect(sentInputs).toEqual([])
    expect(submittedCount).toBe(0)
  })

  it('preserves paste progress across post-paste abort so retry sends Enter without pasting twice (#11)', async () => {
    const runtime = createTerminalSelectionCommentRuntime()
    const { pane, sentInputs } = createStubPane()
    const pastedPayloads: string[] = []
    let externalDialogOpen = false
    let submittedBatches = 0

    const comments = [
      {
        id: 'c-1',
        quote: 'Expected 200',
        comment: 'Why 409?',
        startLine: 2,
        endLine: 2,
        createdAt: 10,
        updatedAt: 10
      }
    ]

    const runAttempt = (ptyId: string, openDialogDuringDelay: boolean) =>
      submitTerminalSelectionComments({
        comments,
        hasTypedTerminalPromptText: false,
        pane,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        getManager: () => null,
        getPaneTransports: () => new Map(),
        readGuardSnapshot: () => ({
          paneKey: 'tab-1:leaf-1',
          ptyId,
          providerSessionId: 'sess-1',
          paneMounted: true,
          isAgentForeground: true,
          isPtyLocked: false,
          agentWaitingOnPromptOrPermission: false,
          hasExternalModalOrOverlay: externalDialogOpen
        }),
        onSubmitted: () => {
          submittedBatches += 1
        },
        shouldFocusAfterSubmit: () => false,
        runtime,
        deps: {
          pastePayload: async (payload) => {
            pastedPayloads.push(payload)
            return true
          },
          waitForEnterDelay: async () => {
            if (openDialogDuringDelay) {
              externalDialogOpen = true
            }
          },
          isTargetStillMounted: () => true,
          recordInput: () => {}
        }
      })

    // First attempt pastes, then external dialog aborts before Enter -> paste progress is recorded.
    expect(await runAttempt('pty-1', true)).toEqual({ status: 'aborted' })
    expect(pastedPayloads).toHaveLength(1)
    expect(sentInputs).toEqual([])
    expect(submittedBatches).toBe(0)

    // Dialog closes -> retry on same target & batch skips duplicate paste and delivers Enter.
    externalDialogOpen = false
    expect(await runAttempt('pty-1', false)).toEqual({ status: 'submitted', count: 1 })
    expect(pastedPayloads).toHaveLength(1)
    expect(sentInputs).toEqual(['\r'])
    expect(submittedBatches).toBe(1)

    // Stale paste progress is invalidated when PTY changes or prompt resets.
    expect(await runAttempt('pty-1', true)).toEqual({ status: 'aborted' })
    expect(pastedPayloads).toHaveLength(2)
    externalDialogOpen = false
    runtime.observeTerminalInput('tab-1:leaf-1', '\x03')
    expect(await runAttempt('pty-1', false)).toEqual({ status: 'submitted', count: 1 })
    expect(pastedPayloads).toHaveLength(3)
    expect(sentInputs).toEqual(['\r', '\r'])
  })

  it('removes only unchanged submitted comment versions, keeping comments added or edited mid-submit (#12)', () => {
    let clock = 100
    let seq = 0
    const store = createTerminalSelectionCommentStore({
      now: () => {
        clock += 10
        return clock
      },
      createId: () => `c-${++seq}`
    })
    const range = { start: { x: 0, y: 1 }, end: { x: 5, y: 1 } }

    store.openCreateDraft('term-1', {
      quote: 'Line A',
      startLine: 1,
      endLine: 1,
      selectionRange: range
    })
    store.updateDraftText('term-1', 'Comment A')
    store.commitDraft('term-1')

    store.openCreateDraft('term-1', {
      quote: 'Line C',
      startLine: 3,
      endLine: 3,
      selectionRange: range
    })
    store.updateDraftText('term-1', 'Comment C v1')
    store.commitDraft('term-1')

    // Capture batch submitted at start of send: A (updatedAt 110) and C (updatedAt 120).
    const submittedVersions = store.getComments('term-1').map((item) => ({
      id: item.id,
      updatedAt: item.updatedAt
    }))

    // While submit is in flight, user adds B and edits C.
    store.openCreateDraft('term-1', {
      quote: 'Line B',
      startLine: 2,
      endLine: 2,
      selectionRange: range
    })
    store.updateDraftText('term-1', 'Comment B added mid-submit')
    store.commitDraft('term-1')

    store.openEditDraft('term-1', 'c-2')
    store.updateDraftText('term-1', 'Comment C v2 edited mid-submit')
    store.commitDraft('term-1')

    const removed = store.removeSubmittedComments('term-1', submittedVersions)
    expect(removed.map((item) => item.id)).toEqual(['c-1'])
    expect(
      store.getComments('term-1').map((item) => ({ id: item.id, comment: item.comment }))
    ).toEqual([
      { id: 'c-2', comment: 'Comment C v2 edited mid-submit' },
      { id: 'c-3', comment: 'Comment B added mid-submit' }
    ])
  })
})

describe('Composer maximum height clamping (#13 / r5107748622)', () => {
  it('clamps bottom-edge placement using the grown 198px composer height so the footer stays inside the pane', () => {
    expect(TERMINAL_SELECTION_COMPOSER_MAX_SIZE).toEqual({ width: 288, height: 198 })
    const position = computeComposerPosition({
      selectionRange: { start: { x: 4, y: 29 }, end: { x: 24, y: 29 } },
      viewportY: 0,
      cols: 100,
      rows: 30,
      screenRect: { left: 8, top: 28, width: 800, height: 600 },
      containerSize: { width: 820, height: 640 },
      popoverSize: TERMINAL_SELECTION_COMPOSER_MAX_SIZE,
      topInset: 28
    })

    expect(position.top + TERMINAL_SELECTION_COMPOSER_MAX_SIZE.height).toBeLessThanOrEqual(640 - 8)
    expect(position.top).toBeGreaterThanOrEqual(28 + 8)
  })
})
