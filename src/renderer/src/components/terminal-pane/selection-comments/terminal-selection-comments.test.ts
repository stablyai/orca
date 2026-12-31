import { describe, expect, it } from 'vitest'
import { formatTerminalSelectionComments } from './terminal-selection-comment-format'
import {
  computeComposerPosition,
  computeVisibleCommentMarkers
} from './terminal-selection-comment-geometry'
import {
  createInitialPromptPresenceState,
  hasPromptPresence,
  isAgentWaitingOnPromptOrPermission,
  isSelectionCommentEligibleTerminal,
  resolveComposerKeyIntent,
  shouldAbortPendingCommentSubmitAfterPaste,
  shouldSubmitPendingCommentsOnTerminalEnter,
  updatePromptPresence
} from './terminal-selection-comment-policy'
import { createTerminalSelectionCommentStore } from './terminal-selection-comment-store'

describe('formatTerminalSelectionComments', () => {
  it('formats a single quote with its comment directly below it', () => {
    const message = formatTerminalSelectionComments([
      {
        quote: 'Expected 200, received 409',
        comment: 'Could this be a duplicate request?'
      }
    ])

    expect(message).toBe('> Expected 200, received 409\nCould this be a duplicate request?')
  })

  it('formats multiple quotes and comments into one message in order', () => {
    const message = formatTerminalSelectionComments([
      {
        quote: 'Expected 200, received 409',
        comment: 'Could this be a duplicate request?'
      },
      {
        quote: 'Retrying in 5 seconds',
        comment: 'Should we retry a conflict at all?'
      }
    ])

    expect(message).toBe(
      '> Expected 200, received 409\n' +
        'Could this be a duplicate request?\n\n' +
        '> Retrying in 5 seconds\n' +
        'Should we retry a conflict at all?'
    )
  })

  it('combines existing prompt text ahead of the formatted comments', () => {
    const message = formatTerminalSelectionComments(
      [
        {
          quote: 'Expected 200, received 409',
          comment: 'Could this be a duplicate request?'
        }
      ],
      { existingPromptText: 'Can you investigate this test failure?' }
    )

    expect(message).toBe(
      'Can you investigate this test failure?\n\n' +
        '> Expected 200, received 409\n' +
        'Could this be a duplicate request?'
    )
  })

  it('prepends a blank-line separator when appending to text already typed in the terminal prompt', () => {
    const message = formatTerminalSelectionComments(
      [
        {
          quote: 'Retrying in 5 seconds',
          comment: 'Should we retry a conflict at all?'
        }
      ],
      { appendToExistingPrompt: true }
    )

    expect(message).toBe('\n\n> Retrying in 5 seconds\nShould we retry a conflict at all?')
  })

  it('preserves multi-line quotes, blank lines inside quotes, and special characters', () => {
    const message = formatTerminalSelectionComments([
      {
        quote: 'const x = `$HOME` | grep "foo"\r\n\r\nreturn <Result />',
        comment: 'First line\nSecond line with $1 & `backticks`'
      }
    ])

    expect(message).toBe(
      '> const x = `$HOME` | grep "foo"\n' +
        '>\n' +
        '> return <Result />\n' +
        'First line\n' +
        'Second line with $1 & `backticks`'
    )
  })

  it('returns an empty string when there are no comments', () => {
    expect(formatTerminalSelectionComments([])).toBe('')
    expect(formatTerminalSelectionComments([], { existingPromptText: 'hello' })).toBe('')
  })
})

describe('createTerminalSelectionCommentStore', () => {
  const selectionRange = { start: { x: 2, y: 10 }, end: { x: 27, y: 10 } }

  it('creates, accumulates, edits, and explicitly deletes pending comments', () => {
    let clock = 1000
    let seq = 0
    const store = createTerminalSelectionCommentStore({
      now: () => {
        clock += 10
        return clock
      },
      createId: () => `comment-${++seq}`
    })

    const draft1 = store.openCreateDraft('tab-1:leaf-1', {
      quote: 'Expected 200, received 409',
      startLine: 10,
      endLine: 10,
      selectionRange
    })
    expect(draft1?.mode).toBe('create')
    store.updateDraftText('tab-1:leaf-1', 'Could this be a duplicate request?')
    const firstCommit = store.commitDraft('tab-1:leaf-1')
    expect(firstCommit.saved).toEqual({
      id: 'comment-1',
      quote: 'Expected 200, received 409',
      comment: 'Could this be a duplicate request?',
      startLine: 10,
      endLine: 10,
      createdAt: 1010,
      updatedAt: 1010
    })
    expect(store.getDraft('tab-1:leaf-1')).toBeNull()

    store.openCreateDraft('tab-1:leaf-1', {
      quote: 'Retrying in 5 seconds',
      startLine: 14,
      endLine: 14,
      selectionRange: { start: { x: 0, y: 14 }, end: { x: 21, y: 14 } }
    })
    store.updateDraftText('tab-1:leaf-1', 'Should we retry a conflict at all?')
    store.commitDraft('tab-1:leaf-1')
    expect(store.getComments('tab-1:leaf-1')).toHaveLength(2)

    const editDraft = store.openEditDraft('tab-1:leaf-1', 'comment-1')
    expect(editDraft?.mode).toBe('edit')
    expect(editDraft?.text).toBe('Could this be a duplicate request?')
    store.updateDraftText('tab-1:leaf-1', 'Could this be an idempotency bug?')
    const editCommit = store.commitDraft('tab-1:leaf-1')
    expect(editCommit.saved).toEqual({
      id: 'comment-1',
      quote: 'Expected 200, received 409',
      comment: 'Could this be an idempotency bug?',
      startLine: 10,
      endLine: 10,
      createdAt: 1010,
      updatedAt: 1030
    })

    // Deleting a single comment removes only that target comment.
    expect(store.deleteComment('tab-1:leaf-1', 'comment-1')).toBe(true)
    expect(store.getComments('tab-1:leaf-1').map((item) => item.id)).toEqual(['comment-2'])
  })

  it('leaves no marker when closing or committing an empty create field, and preserves non-empty drafts and existing comments on close', () => {
    const store = createTerminalSelectionCommentStore({ now: () => 500, createId: () => 'c-1' })

    // Empty create draft leaves no marker on close or commit.
    store.openCreateDraft('term-a', {
      quote: 'Just copying this line',
      startLine: 3,
      endLine: 3,
      selectionRange
    })
    expect(store.closeDraft('term-a')).toEqual({
      preserved: null,
      hadDraft: true,
      mode: 'create'
    })
    expect(store.getComments('term-a')).toEqual([])

    store.openCreateDraft('term-a', {
      quote: 'Just copying this line',
      startLine: 3,
      endLine: 3,
      selectionRange
    })
    store.updateDraftText('term-a', '   \n  ')
    expect(store.commitDraft('term-a')).toEqual({ saved: null, mode: 'create' })
    expect(store.getComments('term-a')).toEqual([])

    // Non-empty create draft is preserved on Escape/blur/session switch.
    store.openCreateDraft('term-a', {
      quote: 'Timeout exceeded',
      startLine: 8,
      endLine: 8,
      selectionRange
    })
    store.updateDraftText('term-a', 'Why did this time out?')
    const closedNew = store.closeDraft('term-a')
    expect(closedNew.preserved?.comment).toBe('Why did this time out?')
    expect(store.getComments('term-a')).toHaveLength(1)

    // Closing or committing an emptied edit draft preserves the existing comment rather than deleting it.
    store.openEditDraft('term-a', 'c-1')
    store.updateDraftText('term-a', '   ')
    const closedEdit = store.closeDraft('term-a')
    expect(closedEdit.preserved?.comment).toBe('Why did this time out?')
    expect(store.getComments('term-a')[0]?.comment).toBe('Why did this time out?')

    // Closing a modified edit draft preserves the updated text.
    store.openEditDraft('term-a', 'c-1')
    store.updateDraftText('term-a', 'Why did the upstream call time out?')
    store.closeDraft('term-a')
    expect(store.getComments('term-a')[0]?.comment).toBe('Why did the upstream call time out?')

    // Explicit delete while editing removes the comment and closes the edit draft cleanly.
    store.openEditDraft('term-a', 'c-1')
    expect(store.deleteComment('term-a', 'c-1')).toBe(true)
    expect(store.getComments('term-a')).toEqual([])
    expect(store.getDraft('term-a')).toBeNull()
  })

  it('isolates pending comments per terminal and cleans up only the disposed terminal', () => {
    let seq = 0
    const store = createTerminalSelectionCommentStore({
      now: () => 100,
      createId: () => `id-${++seq}`
    })

    store.openCreateDraft('term-a', {
      quote: 'Alpha',
      startLine: 1,
      endLine: 1,
      selectionRange
    })
    store.updateDraftText('term-a', 'Note A')
    store.commitDraft('term-a')

    store.openCreateDraft('term-b', {
      quote: 'Beta',
      startLine: 2,
      endLine: 2,
      selectionRange
    })
    store.updateDraftText('term-b', 'Note B')
    store.commitDraft('term-b')

    expect(store.getComments('term-a').map((c) => c.comment)).toEqual(['Note A'])
    expect(store.getComments('term-b').map((c) => c.comment)).toEqual(['Note B'])

    store.disposeTerminal('term-a')
    expect(store.getComments('term-a')).toEqual([])
    expect(store.getComments('term-b').map((c) => c.comment)).toEqual(['Note B'])
  })

  it('discards an unsaved create draft only when explicitly requested', () => {
    const store = createTerminalSelectionCommentStore({ now: () => 100, createId: () => 'id-1' })
    store.openCreateDraft('term-a', {
      quote: 'Warn',
      startLine: 4,
      endLine: 4,
      selectionRange
    })
    store.updateDraftText('term-a', 'Draft to discard')
    expect(store.discardCreateDraft('term-a')).toBe(true)
    expect(store.getDraft('term-a')).toBeNull()
    expect(store.getComments('term-a')).toEqual([])
  })
})

describe('terminal selection comment eligibility and interaction policy', () => {
  it('enables only when opt-in setting is on and the terminal runs an agent, never ordinary shells', () => {
    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: false,
        foregroundAgent: { agent: 'claude' }
      })
    ).toBe(false)

    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: true,
        foregroundAgent: { agent: 'claude' }
      })
    ).toBe(true)

    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: true,
        foregroundAgent: { agent: 'codex' }
      })
    ).toBe(true)

    // Ordinary shells and exited agent panes must stay excluded.
    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: true,
        foregroundAgent: { shellForeground: true, agent: 'claude' },
        launchConfigAgentType: 'claude'
      })
    ).toBe(false)

    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: true,
        foregroundAgent: { routingRevoked: true },
        launchConfigAgentType: 'codex'
      })
    ).toBe(false)

    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: true,
        terminalTitle: 'zsh'
      })
    ).toBe(false)

    // Covered by native chat view -> inactive.
    expect(
      isSelectionCommentEligibleTerminal({
        settingEnabled: true,
        foregroundAgent: { agent: 'codex' },
        isChatViewCovered: true
      })
    ).toBe(false)
  })

  it('preserves Cmd+C, Ctrl+C, and Ctrl+Shift+C copy shortcuts cleanly without leaving markers', () => {
    // macOS Cmd+C on an empty composer copies terminal selection and closes cleanly.
    expect(
      resolveComposerKeyIntent({
        key: 'c',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        platform: 'darwin',
        hasComposerTextSelection: false,
        hasDraftText: false,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'copyTerminalSelection', closeEmptyDraft: true })

    // Windows/Linux Ctrl+C and Ctrl+Shift+C on an empty composer copy terminal selection and close cleanly.
    expect(
      resolveComposerKeyIntent({
        key: 'c',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        platform: 'win32',
        hasComposerTextSelection: false,
        hasDraftText: false,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'copyTerminalSelection', closeEmptyDraft: true })

    expect(
      resolveComposerKeyIntent({
        key: 'C',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        isComposing: false,
        platform: 'linux',
        hasComposerTextSelection: false,
        hasDraftText: false,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'copyTerminalSelection', closeEmptyDraft: true })

    // When text inside the composer itself is selected, let native copy handle it.
    expect(
      resolveComposerKeyIntent({
        key: 'c',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        platform: 'darwin',
        hasComposerTextSelection: true,
        hasDraftText: true,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'native' })

    // Enter commits, Shift+Enter inserts a newline, Escape closes preserving draft, IME ignores.
    expect(
      resolveComposerKeyIntent({
        key: 'Enter',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        platform: 'darwin',
        hasComposerTextSelection: false,
        hasDraftText: true,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'commit' })

    expect(
      resolveComposerKeyIntent({
        key: 'Enter',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
        isComposing: false,
        platform: 'darwin',
        hasComposerTextSelection: false,
        hasDraftText: true,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'native' })

    expect(
      resolveComposerKeyIntent({
        key: 'Escape',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        platform: 'darwin',
        hasComposerTextSelection: false,
        hasDraftText: true,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'closePreservingDraft' })

    expect(
      resolveComposerKeyIntent({
        key: 'Enter',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: true,
        platform: 'darwin',
        hasComposerTextSelection: false,
        hasDraftText: true,
        hasTerminalSelection: true
      })
    ).toEqual({ type: 'ignore' })
  })

  it('submits pending comments on plain Enter only when safe, and suppresses during permission prompts or modals', () => {
    const plainEnter = {
      key: 'Enter',
      code: 'Enter',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false
    }

    expect(
      shouldSubmitPendingCommentsOnTerminalEnter({
        eligible: true,
        pendingCommentCount: 2,
        composerOpen: false,
        submissionInFlight: false,
        hasExternalModalOrOverlay: false,
        agentWaitingOnPromptOrPermission: false,
        event: plainEnter
      })
    ).toBe(true)

    // Permission dialog / question prompt active -> never hijack Enter!
    expect(
      isAgentWaitingOnPromptOrPermission({
        state: 'waiting'
      })
    ).toBe(true)
    expect(
      isAgentWaitingOnPromptOrPermission({
        state: 'blocked'
      })
    ).toBe(true)
    expect(
      isAgentWaitingOnPromptOrPermission({
        state: 'working',
        interactivePrompt: '{"questions":[]}'
      })
    ).toBe(true)
    expect(
      isAgentWaitingOnPromptOrPermission({
        state: 'working',
        pendingPromptIds: ['prompt-1']
      })
    ).toBe(true)
    expect(
      isAgentWaitingOnPromptOrPermission({
        state: 'waiting',
        restoredUnconfirmed: true
      })
    ).toBe(false)

    expect(
      shouldSubmitPendingCommentsOnTerminalEnter({
        eligible: true,
        pendingCommentCount: 2,
        composerOpen: false,
        submissionInFlight: false,
        hasExternalModalOrOverlay: false,
        agentWaitingOnPromptOrPermission: true,
        event: plainEnter
      })
    ).toBe(false)

    // External dialog taking focus -> suppress Enter submission.
    expect(
      shouldSubmitPendingCommentsOnTerminalEnter({
        eligible: true,
        pendingCommentCount: 2,
        composerOpen: false,
        submissionInFlight: false,
        hasExternalModalOrOverlay: true,
        agentWaitingOnPromptOrPermission: false,
        event: plainEnter
      })
    ).toBe(false)

    // Modified Enter (Shift+Enter) or open composer -> do not submit comments.
    expect(
      shouldSubmitPendingCommentsOnTerminalEnter({
        eligible: true,
        pendingCommentCount: 2,
        composerOpen: false,
        submissionInFlight: false,
        hasExternalModalOrOverlay: false,
        agentWaitingOnPromptOrPermission: false,
        event: { ...plainEnter, shiftKey: true }
      })
    ).toBe(false)

    expect(
      shouldSubmitPendingCommentsOnTerminalEnter({
        eligible: true,
        pendingCommentCount: 2,
        composerOpen: true,
        submissionInFlight: false,
        hasExternalModalOrOverlay: false,
        agentWaitingOnPromptOrPermission: false,
        event: plainEnter
      })
    ).toBe(false)
  })

  it('aborts post-paste Enter if the session changes or a permission dialog appears mid-submit', () => {
    const before = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      providerSessionId: 'sess-1',
      paneMounted: true,
      isAgentForeground: true,
      isPtyLocked: false,
      agentWaitingOnPromptOrPermission: false,
      hasExternalModalOrOverlay: false
    }

    expect(shouldAbortPendingCommentSubmitAfterPaste(before, { ...before })).toBe(false)
    expect(shouldAbortPendingCommentSubmitAfterPaste(before, { ...before, ptyId: 'pty-2' })).toBe(
      true
    )
    expect(
      shouldAbortPendingCommentSubmitAfterPaste(before, {
        ...before,
        providerSessionId: 'sess-2'
      })
    ).toBe(true)
    expect(
      shouldAbortPendingCommentSubmitAfterPaste(before, {
        ...before,
        agentWaitingOnPromptOrPermission: true
      })
    ).toBe(true)
    expect(
      shouldAbortPendingCommentSubmitAfterPaste(before, {
        ...before,
        hasExternalModalOrOverlay: true
      })
    ).toBe(true)
    expect(
      shouldAbortPendingCommentSubmitAfterPaste(before, { ...before, paneMounted: false })
    ).toBe(true)
  })

  it('tracks whether the user already typed prompt text and resets on submit or cancel', () => {
    let draft = createInitialPromptPresenceState()
    draft = updatePromptPresence(draft, 'Why?')
    expect(draft.charCount).toBe(4)
    expect(hasPromptPresence(draft)).toBe(true)
    draft = updatePromptPresence(draft, '\x7f')
    expect(draft.charCount).toBe(3)
    draft = updatePromptPresence(draft, '\x1b[A')
    expect(draft.charCount).toBe(3)
    draft = updatePromptPresence(draft, '\r')
    expect(hasPromptPresence(draft)).toBe(false)
    expect(
      hasPromptPresence(updatePromptPresence(updatePromptPresence(draft, 'hello'), '\x03'))
    ).toBe(false)
    expect(
      hasPromptPresence(updatePromptPresence(updatePromptPresence(draft, 'hello'), '\x15'))
    ).toBe(false)
  })
})

describe('terminal selection comment geometry', () => {
  it('places the composer beside the selection and clamps cleanly inside the pane viewport', () => {
    const rightSide = computeComposerPosition({
      selectionRange: { start: { x: 4, y: 5 }, end: { x: 24, y: 5 } },
      viewportY: 0,
      cols: 100,
      rows: 30,
      screenRect: { left: 8, top: 28, width: 800, height: 600 },
      containerSize: { width: 820, height: 640 },
      popoverSize: { width: 280, height: 120 },
      topInset: 28
    })
    expect(rightSide.placement).toBe('right')
    expect(rightSide.left).toBeGreaterThanOrEqual(8)
    expect(rightSide.left + 280).toBeLessThanOrEqual(820 - 8)
    expect(rightSide.top).toBeGreaterThanOrEqual(28)
    expect(rightSide.top + 120).toBeLessThanOrEqual(640 - 8)

    // Near bottom-right corner, clamps cleanly within container bounds.
    const clamped = computeComposerPosition({
      selectionRange: { start: { x: 75, y: 29 }, end: { x: 99, y: 29 } },
      viewportY: 0,
      cols: 100,
      rows: 30,
      screenRect: { left: 8, top: 28, width: 800, height: 600 },
      containerSize: { width: 820, height: 640 },
      popoverSize: { width: 280, height: 120 },
      topInset: 28
    })
    expect(clamped.left).toBeGreaterThanOrEqual(8)
    expect(clamped.left + 280).toBeLessThanOrEqual(820 - 8)
    expect(clamped.top).toBeGreaterThanOrEqual(28)
    expect(clamped.top + 120).toBeLessThanOrEqual(640 - 8)
  })

  it('computes visible line markers relative to viewportY and skips scrolled-off comments', () => {
    const markers = computeVisibleCommentMarkers({
      comments: [
        {
          id: 'c-1',
          quote: 'Off top',
          comment: 'Too high',
          startLine: 2,
          endLine: 2,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: 'c-2',
          quote: 'Visible range',
          comment: 'Check this',
          startLine: 12,
          endLine: 14,
          createdAt: 2,
          updatedAt: 2
        },
        {
          id: 'c-3',
          quote: 'Off bottom',
          comment: 'Too low',
          startLine: 45,
          endLine: 45,
          createdAt: 3,
          updatedAt: 3
        }
      ],
      viewportY: 10,
      rows: 20,
      screenRect: { left: 8, top: 20, width: 800, height: 400 }
    })

    expect(markers).toHaveLength(1)
    expect(markers[0]).toEqual({
      comment: {
        id: 'c-2',
        quote: 'Visible range',
        comment: 'Check this',
        startLine: 12,
        endLine: 14,
        createdAt: 2,
        updatedAt: 2
      },
      top: 60,
      height: 60,
      startRow: 2,
      endRow: 4
    })
  })
})
