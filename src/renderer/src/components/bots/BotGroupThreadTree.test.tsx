// @vitest-environment happy-dom
import { createRef, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../shared/bot-types'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import { clearNativeChatComposerDraftsForTests } from '../native-chat/drafts/native-chat-draft-reset'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { BotGroupReplyBanner, type BotGroupReplyTarget } from './BotGroupReplyBanner'
import { BotGroupNewReplyPill } from './BotGroupNewReplyPill'
import { useBotGroupReplyTarget } from './use-bot-group-reply-target'
import { useBotGroupThreadNavigation } from './use-bot-group-thread-navigation'
import { offViewportDirection } from './bot-group-thread-viewport'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

function makeTurn(
  operationId: string,
  botId: string,
  botName: string,
  reply: string
): BotGroupTurn {
  return {
    operationId,
    botId,
    botName,
    avatar: null,
    agent: 'codex',
    sessionId: `bot-group-member-${botId}`,
    reply,
    outcome: 'success',
    durationMs: 1200
  }
}

function ownerMessage(
  id: string,
  sequence: number,
  text: string,
  extra: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  return {
    id,
    sequence,
    groupId: 'group-1',
    createdAt: 1_700_000_000_000 + sequence * 60_000,
    text,
    author: { kind: 'owner' },
    turns: [],
    ...extra
  }
}

function renderTree(
  messages: BotGroupMessage[],
  options: {
    initialCollapsed?: string[]
    onReplyToMessage?: (target: BotGroupReplyTarget) => void
    onLoadEarlier?: () => void
    maxVisualDepth?: number
  } = {}
) {
  const forest = buildBotGroupThreadForest(messages, [], {
    maxVisualDepth: options.maxVisualDepth ?? 3
  })
  const ownerRows = new Map<string, NativeChatMessage>(
    messages
      .filter((message) => message.author.kind === 'owner')
      .map((message) => [
        message.id,
        {
          id: message.id,
          role: 'user',
          blocks: botGroupOwnerMessageBlocks(message),
          timestamp: message.createdAt,
          source: 'transcript'
        }
      ])
  )

  function Harness(): React.JSX.Element {
    const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
      () => new Set(options.initialCollapsed ?? [])
    )
    const toggle = (branchId: string): void => {
      setCollapsedIds((prev) => {
        const next = new Set(prev)
        if (next.has(branchId)) {
          next.delete(branchId)
        } else {
          next.add(branchId)
        }
        return next
      })
    }
    const expand = (branchId: string): void => {
      setCollapsedIds((prev) => {
        if (!prev.has(branchId)) {
          return prev
        }
        const next = new Set(prev)
        next.delete(branchId)
        return next
      })
    }
    return (
      <TooltipProvider>
        <BotGroupThreadTree
          forest={forest}
          hostId="local"
          groupId="group-1"
          tabId="tab-1"
          isVisible
          sessions={new Map()}
          fileContexts={new Map()}
          roomContext={null}
          roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
          roomRows={new BotGroupTranscriptRows()}
          ownerRows={ownerRows}
          maxVisualDepth={options.maxVisualDepth}
          collapsedIds={collapsedIds}
          onToggleCollapse={toggle}
          onExpandBranch={expand}
          onStop={() => {}}
          onReplyToMessage={options.onReplyToMessage ?? (() => {})}
          onReplyToBot={() => {}}
          onLoadEarlier={options.onLoadEarlier}
          scrollMessageToTop={() => {}}
        />
      </TooltipProvider>
    )
  }

  return render(<Harness />)
}

describe('BotGroupThreadTree', () => {
  it('shows always-visible minus buttons only on parents with children and never renders inline composers or correction buttons', () => {
    const { container } = renderTree([
      ownerMessage('root-parent', 1, 'Shared release question', {
        turns: [
          makeTurn('op-leaf', 'bot-a', 'Release Bot', 'Leaf turn with no children.'),
          makeTurn('op-parent', 'bot-b', 'Code Reviewer', 'Parent turn with follow-up.')
        ]
      }),
      ownerMessage('child-followup', 2, 'Follow-up under Code Reviewer', {
        displayPlacement: { kind: 'attach', messageId: 'root-parent', operationId: 'op-parent' }
      }),
      ownerMessage('root-leaf', 3, 'Standalone owner post with zero replies')
    ])

    const parentNode = container.querySelector('[data-thread-node-id="root-parent"]')!
    const leafTurn = container.querySelector('[data-thread-node-id="turn:op-leaf"]')!
    const parentTurn = container.querySelector('[data-thread-node-id="turn:op-parent"]')!
    const leafOwner = container.querySelector('[data-thread-node-id="root-leaf"]')!

    expect(parentNode.querySelector('[data-threadline-button]')).not.toBeNull()
    expect(parentTurn.querySelector('[data-threadline-button]')).not.toBeNull()
    expect(leafTurn.querySelector('[data-threadline-button]')).toBeNull()
    expect(leafOwner.querySelector('[data-threadline-button]')).toBeNull()

    // No inline per-message composer and zero Move/Split/Detach UI correction buttons.
    expect(container.querySelectorAll('textarea')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /move|split|detach/i })).toBeNull()
  })

  it('collapses into a plus summary row with hidden="until-found" and auto-expands on beforematch', () => {
    const { container } = renderTree([
      ownerMessage('root-1', 1, 'Migration checklist', {
        turns: [makeTurn('op-1', 'bot-a', 'Release Bot', 'Chunked backfill passes verification.')]
      })
    ])

    const root = container.querySelector<HTMLElement>('[data-thread-node-id="root-1"]')!
    const collapseButton = within(root).getByRole('button', {
      name: /Collapse You thread/i
    })
    fireEvent.click(collapseButton)

    const pill = root.querySelector('[data-thread-collapsed-pill]')
    expect(pill).not.toBeNull()
    expect(pill?.textContent).toContain('1 reply')

    const untilFound = root.querySelector('[data-thread-until-found="hidden"]')
    expect(untilFound).not.toBeNull()
    expect(untilFound?.getAttribute('hidden')).toBe('until-found')

    // Native Find-in-page dispatches beforematch on the hidden="until-found" container.
    fireEvent(untilFound!, new Event('beforematch', { bubbles: true }))
    expect(root.querySelector('[data-thread-collapsed-pill]')).toBeNull()
    expect(root.querySelector('[data-thread-until-found="visible"]')).not.toBeNull()
  })

  it('targets the exact second bot turn when clicking Reply on the second bot answer', () => {
    const onReplyToMessage = vi.fn()
    const { container } = renderTree(
      [
        ownerMessage('shared-msg', 1, 'Check release blockers', {
          turns: [
            makeTurn('op-1', 'bot-release', 'Release Bot', 'Builds are green.'),
            makeTurn('op-2', 'bot-reviewer', 'Code Reviewer', 'Lock duration needs chunking.')
          ]
        })
      ],
      { onReplyToMessage }
    )

    const secondTurn = container.querySelector<HTMLElement>('[data-thread-node-id="turn:op-2"]')!
    const replyButton = within(secondTurn).getByRole('button', {
      name: /Reply to Code Reviewer/i
    })
    fireEvent.click(replyButton)

    expect(onReplyToMessage).toHaveBeenCalledWith({
      messageId: 'shared-msg',
      operationId: 'op-2',
      botId: 'bot-reviewer',
      authorName: 'Code Reviewer',
      previewText: 'Lock duration needs chunking.'
    })
  })

  it('caps visual indentation past depth 3 with a continuation indicator', () => {
    const { container } = renderTree([
      ownerMessage('m0', 1, 'Level 0 root', {
        turns: [makeTurn('t1', 'bot-a', 'Code Reviewer', 'Level 1 turn')]
      }),
      ownerMessage('m2', 2, 'Level 2 reply', {
        displayPlacement: { kind: 'attach', messageId: 'm0', operationId: 't1' },
        turns: [makeTurn('t3', 'bot-a', 'Code Reviewer', 'Level 3 turn')]
      }),
      ownerMessage('m4', 3, 'Level 4 deep reply', {
        displayPlacement: { kind: 'attach', messageId: 'm2', operationId: 't3' }
      })
    ])

    const cappedSlot = container.querySelector('[data-thread-depth-capped="true"]')
    expect(cappedSlot).not.toBeNull()
    expect(cappedSlot?.textContent).toContain('Continuing from Code Reviewer')
    expect(cappedSlot?.textContent).toContain('L4')
    const level4Node = container.querySelector('[data-thread-node-id="m4"]')
    expect(level4Node?.getAttribute('data-thread-visual-depth')).toBe('3')
  })

  it('groups off-page replies under a loadable earlier-parent placeholder that calls onLoadEarlier', () => {
    const onLoadEarlier = vi.fn()
    const { container } = renderTree(
      [
        ownerMessage('orphan-child', 42, 'Follow-up to archived thread', {
          rootRequestId: 'archived-root',
          rootSequence: 2,
          displayPlacement: { kind: 'attach', messageId: 'archived-root' }
        })
      ],
      { onLoadEarlier }
    )

    const placeholder = container.querySelector<HTMLElement>('[data-thread-kind="missing-parent"]')
    expect(placeholder).not.toBeNull()
    const loadButton = within(placeholder!).getByRole('button', {
      name: /Load earlier parent/i
    })
    fireEvent.click(loadButton)
    expect(onLoadEarlier).toHaveBeenCalledTimes(1)
  })
})

describe('BotGroupReplyBanner and BotGroupNewReplyPill', () => {
  it('dismisses BotGroupReplyBanner on Cancel click and Escape', () => {
    const onCancel = vi.fn()
    render(
      <BotGroupReplyBanner
        target={{
          messageId: 'msg-1',
          operationId: 'op-2',
          botId: 'bot-reviewer',
          authorName: 'Code Reviewer',
          previewText: 'Chunked transaction fixes the write lock.'
        }}
        onCancel={onCancel}
      />
    )

    const bannerGroup = screen.getByRole('group', { name: /Replying to Code Reviewer/i })
    expect(screen.getByText(/Replying to Code Reviewer:/i)).toBeTruthy()
    expect(bannerGroup.textContent).not.toContain('Replying to Code Reviewer :')
    fireEvent.keyDown(bannerGroup, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Cancel reply/i }))
    expect(onCancel).toHaveBeenCalledTimes(2)
  })

  it('triggers onView and onDismiss on BotGroupNewReplyPill', () => {
    const onView = vi.fn()
    const onDismiss = vi.fn()
    render(
      <BotGroupNewReplyPill
        notice={{
          nodeId: 'turn:op-2',
          direction: 'up',
          authorName: 'Code Reviewer',
          topicPreview: 'Release 2.4 checklist',
          count: 2
        }}
        onView={onView}
        onDismiss={onDismiss}
      />
    )

    expect(screen.getByText(/Code Reviewer replied in "Release 2.4 checklist"/i)).toBeTruthy()
    expect(screen.getByText('+1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onView).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})

describe('BotGroupThreadTree regressions (R85-001, R85-002, R85-004)', () => {
  const orphanGroup: BotGroup = {
    id: 'orphan-room',
    name: 'Orphan Regression Room',
    hostId: 'local',
    folder: '/work/orphan',
    folderWorkspaceId: 'w-orphan',
    revision: 1,
    createdAt: 1,
    replyMode: { kind: 'mentions' },
    members: [{ botId: 'old-bot', sessionId: 'bot-group-member-old' }]
  }
  const orphanBots: readonly Bot[] = [
    {
      id: 'old-bot',
      name: 'Archived Bot',
      hostId: 'local',
      folder: 'archived-bot',
      folderWorkspaceId: 'w-old',
      agent: 'codex',
      avatar: null,
      paused: false,
      permissionMode: 'ask',
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      chatSessionId: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    }
  ]

  it('clears stale replyTarget/displayPlacement when replying to an orphaned off-page turn without messageId, while keeping exact placement when messageId is known', () => {
    const scope = `bot-group:${orphanGroup.id}`
    const orphanTurn = makeTurn('orphan-op', 'old-bot', 'Archived Bot', 'Older finished report')

    function renderOrphanHarness(knownParent: boolean) {
      const visible = ownerMessage('current-topic', 40, 'Current visible topic')
      const linked = ownerMessage('linked-followup', 41, 'Known link to earlier reply', {
        displayPlacement: {
          kind: 'attach',
          messageId: 'archived-root',
          operationId: orphanTurn.operationId
        }
      })
      const messages = knownParent ? [visible, linked] : [visible]
      const forest = buildBotGroupThreadForest(messages, [
        { order: { after: 40, reply: 1 }, turn: orphanTurn }
      ])
      let latestState: ReturnType<typeof useBotGroupReplyTarget> | null = null

      function Harness(): React.JSX.Element {
        const inputRef = useRef<HTMLTextAreaElement>(null)
        const composerRef = useRef<NativeChatComposerHandle>({
          insertAgentReferences: () => false,
          focus: () => {
            inputRef.current?.focus()
            return true
          },
          insertTypedText: () => false,
          acceptsText: () => true,
          appendText: () => {},
          handlePasteEvent: () => {},
          pasteFromClipboard: () => {},
          contains: () => false
        })
        const state = useBotGroupReplyTarget({
          roomId: orphanGroup.id,
          group: orphanGroup,
          bots: orphanBots,
          composerRef
        })
        latestState = state
        return (
          <TooltipProvider>
            <BotGroupThreadTree
              forest={forest}
              hostId="local"
              groupId={orphanGroup.id}
              tabId="tab-orphan"
              isVisible
              sessions={new Map()}
              fileContexts={new Map()}
              roomContext={null}
              roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
              roomRows={new BotGroupTranscriptRows()}
              ownerRows={new Map()}
              collapsedIds={new Set()}
              onToggleCollapse={() => {}}
              onStop={() => {}}
              onReplyToMessage={state.replyToMessage}
              onReplyToBot={state.replyToBot}
              scrollMessageToTop={() => {}}
            />
            <BotGroupReplyBanner target={state.replyTarget} onCancel={state.clearReplyTarget} />
            <textarea ref={inputRef} aria-label="Probe composer" />
          </TooltipProvider>
        )
      }

      const view = render(<Harness />)
      return { view, getState: () => latestState! }
    }

    // Case 1: Active reply target is open -> clicking Reply on orphaned off-page turn clears stale replyState and preserves user draft.
    writeNativeChatDraftCache(scope, 'check archived report')
    const activeCase = renderOrphanHarness(false)
    const currentNode = activeCase.view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="current-topic"]'
    )!
    fireEvent.click(within(currentNode).getByRole('button', { name: 'Reply to message' }))
    expect(activeCase.getState().displayPlacement).toEqual({
      kind: 'attach',
      messageId: 'current-topic'
    })
    expect(activeCase.view.container.querySelector('[data-bot-group-reply-banner]')).not.toBeNull()

    const orphanTurnEl = activeCase.view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:orphan-op"]'
    )!
    fireEvent.click(within(orphanTurnEl).getByRole('button', { name: 'Reply to Archived Bot' }))
    expect(activeCase.getState().replyTarget).toBeNull()
    expect(activeCase.getState().displayPlacement).toBeUndefined()
    expect(activeCase.view.container.querySelector('[data-bot-group-reply-banner]')).toBeNull()
    expect(readNativeChatDraftCache(scope)).toBe('@Archived Bot check archived report')
    expect(document.activeElement).toBe(screen.getByLabelText('Probe composer'))
    activeCase.view.unmount()

    // Case 2: No reply target is open -> clicking Reply on orphaned off-page turn prefills @Archived Bot and keeps displayPlacement undefined.
    clearNativeChatComposerDraftsForTests()
    const freshCase = renderOrphanHarness(false)
    const freshOrphanEl = freshCase.view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:orphan-op"]'
    )!
    fireEvent.click(within(freshOrphanEl).getByRole('button', { name: 'Reply to Archived Bot' }))
    expect(freshCase.getState().replyTarget).toBeNull()
    expect(freshCase.getState().displayPlacement).toBeUndefined()
    expect(readNativeChatDraftCache(scope)).toBe('@Archived Bot ')
    expect(document.activeElement).toBe(screen.getByLabelText('Probe composer'))
    freshCase.view.unmount()

    // Case 3 (contrast): Missing-parent placeholder WITH messageId still sets exact { messageId, operationId } displayPlacement.
    clearNativeChatComposerDraftsForTests()
    const knownCase = renderOrphanHarness(true)
    const knownOrphanEl = knownCase.view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:orphan-op"]'
    )!
    fireEvent.click(within(knownOrphanEl).getByRole('button', { name: 'Reply to Archived Bot' }))
    expect(knownCase.getState().displayPlacement).toEqual({
      kind: 'attach',
      messageId: 'archived-root',
      operationId: 'orphan-op'
    })
    expect(
      knownCase.view.container
        .querySelector('[data-bot-group-reply-banner]')
        ?.getAttribute('data-reply-message-id')
    ).toBe('archived-root')
  })

  it('emits an upward off-viewport jump pill when a reply arrives inside a collapsed older topic whose hidden descendant reports a non-zero viewport rect, and expands+highlights on View', async () => {
    const scrollIntoViewMock = vi.fn()
    let injectReply: (() => void) | null = null

    function NavHarness(): React.JSX.Element {
      const [hasReply, setHasReply] = useState(false)
      const scrollRef = useRef<HTMLDivElement>(null)
      injectReply = () => setHasReply(true)
      const forest = buildBotGroupThreadForest([
        ownerMessage('older', 1, 'Older topic', {
          turns: [
            {
              ...makeTurn('new-op', 'bot-a', 'Archived Bot', ''),
              reply: hasReply ? 'Fresh asynchronous reply' : undefined
            }
          ]
        }),
        ownerMessage('latest', 2, 'Latest topic')
      ])
      const nav = useBotGroupThreadNavigation({ roomId: 'nav-room', forest, scrollRef })
      return (
        <TooltipProvider>
          <div ref={scrollRef} data-testid="probe-scroller">
            <BotGroupThreadTree
              forest={forest}
              hostId="local"
              groupId="nav-room"
              tabId="tab-nav"
              isVisible
              sessions={new Map()}
              fileContexts={new Map()}
              roomContext={null}
              roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
              roomRows={new BotGroupTranscriptRows()}
              ownerRows={new Map()}
              collapsedIds={nav.collapsedIds}
              onToggleCollapse={nav.toggleCollapse}
              onExpandBranch={nav.expandBranch}
              highlightedNodeId={nav.highlightedNodeId}
              onStop={() => {}}
              onReplyToMessage={() => {}}
              onReplyToBot={() => {}}
              scrollMessageToTop={() => {}}
            />
          </div>
          <BotGroupNewReplyPill
            notice={nav.newReplyNotice}
            onView={nav.viewNewReply}
            onDismiss={nav.dismissNewReply}
          />
        </TooltipProvider>
      )
    }

    const { container } = render(<NavHarness />)
    const scroller = screen.getByTestId('probe-scroller')
    const olderNode = container.querySelector<HTMLElement>('[data-thread-node-id="older"]')!
    fireEvent.click(within(olderNode).getByRole('button', { name: 'Collapse You thread' }))

    const collapsedPill = olderNode.querySelector<HTMLElement>('[data-thread-collapsed-pill]')!
    const hiddenTurn = container.querySelector<HTMLElement>('[data-thread-node-id="turn:new-op"]')!

    // Reproduce Chromium's exact hidden="until-found" geometry: collapsed summary row is above viewport
    // (top: -69, bottom: -39), while hidden descendant still reports a non-zero rect inside viewport.
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 760, 260))
    vi.spyOn(collapsedPill, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -69, 760, 30))
    vi.spyOn(hiddenTurn, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 47, 728, 72))
    hiddenTurn.scrollIntoView = scrollIntoViewMock

    expect(offViewportDirection(scroller, 'turn:new-op', 'older')).toBe('up')

    act(() => {
      injectReply?.()
    })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'View' })).toBeTruthy()
    })
    expect(container.querySelector('[data-bot-group-new-reply-pill]')?.textContent).toContain(
      'Archived Bot replied in "Older topic"'
    )

    fireEvent.click(screen.getByRole('button', { name: 'View' }))

    await waitFor(() => {
      expect(olderNode.querySelector('[data-thread-collapsed-pill]')).toBeNull()
      expect(scrollIntoViewMock).toHaveBeenCalledTimes(1)
      expect(hiddenTurn.getAttribute('data-thread-highlighted')).toBe('true')
    })
  })

  it('preserves keyboard focus across collapse and expand disclosure transitions without dropping focus to document.body', () => {
    const { container } = renderTree([
      ownerMessage('root-focus', 1, 'Focus preservation root', {
        turns: [makeTurn('op-focus', 'bot-a', 'Release Bot', 'Child reply')]
      })
    ])

    const root = container.querySelector<HTMLElement>('[data-thread-node-id="root-focus"]')!
    const collapseButton = within(root).getByRole('button', { name: 'Collapse You thread' })
    collapseButton.focus()
    expect(document.activeElement).toBe(collapseButton)

    fireEvent.click(collapseButton)

    const expandButton = within(root).getByRole('button', { name: 'Expand You thread' })
    expect(document.activeElement).toBe(expandButton)
    expect(document.activeElement).not.toBe(document.body)

    fireEvent.click(expandButton)

    const restoredCollapseButton = within(root).getByRole('button', { name: 'Collapse You thread' })
    expect(document.activeElement).toBe(restoredCollapseButton)
    expect(document.activeElement).not.toBe(document.body)
  })
})
