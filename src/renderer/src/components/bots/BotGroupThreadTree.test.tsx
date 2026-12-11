// @vitest-environment happy-dom
import { createRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { BotGroupReplyBanner, type BotGroupReplyTarget } from './BotGroupReplyBanner'
import { BotGroupNewReplyPill } from './BotGroupNewReplyPill'

afterEach(cleanup)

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

    expect(screen.getByText(/Replying to Code Reviewer/i)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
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
