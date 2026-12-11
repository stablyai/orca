// @vitest-environment happy-dom
import { createRef, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Bot } from '../../../../shared/bot-types'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import { clearNativeChatComposerDraftsForTests } from '../native-chat/drafts/native-chat-draft-reset'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../native-chat/pane/ownership/native-chat-view-memory'
import { NativeChatFindBar } from '../native-chat/viewport/find/NativeChatFindBar'
import { useNativeChatFind } from '../native-chat/viewport/find/use-native-chat-find'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { BotGroupReplyBanner } from './BotGroupReplyBanner'
import { BotGroupNewReplyPill } from './BotGroupNewReplyPill'
import { secondBotTurnReply } from './BotGroupThreadTree.fixture'
import { useBotGroupReplyTarget } from './use-bot-group-reply-target'
import { useBotGroupThreadNavigation } from './use-bot-group-thread-navigation'
import { collectBotReplies, findThreadNodeElement } from './bot-group-thread-viewport'
import enLocale from '../../i18n/locales/en.json'
import ruLocale from '../../i18n/locales/ru.json'

const FIND_TAB = { tabId: 'tab-find-remediation', worktreeId: 'wt-find', conversation: 'group:1' }

const testGroup: BotGroup = {
  id: 'group-remediation',
  name: 'Release Crew',
  hostId: 'local',
  folder: '/work/release',
  folderWorkspaceId: 'w-release',
  revision: 1,
  createdAt: 1,
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'bot-release', sessionId: 'bot-group-member-release' },
    { botId: 'bot-reviewer', sessionId: 'bot-group-member-reviewer' },
    { botId: 'bot-tester', sessionId: 'bot-group-member-tester' }
  ]
}

function makeBot(id: string, name: string, agent: Bot['agent']): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `w-${id}`,
    agent,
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
}

const testBots: readonly Bot[] = [
  makeBot('bot-release', 'Release Bot', 'claude'),
  makeBot('bot-reviewer', 'Code Reviewer', 'codex'),
  makeBot('bot-tester', 'Test Runner', 'codex')
]

function makeTurn(
  operationId: string,
  botId: string,
  botName: string,
  reply?: string,
  extra: Partial<BotGroupTurn> = {}
): BotGroupTurn {
  return {
    operationId,
    botId,
    botName,
    avatar: null,
    agent: 'codex',
    sessionId: `bot-group-member-${botId}`,
    ...(reply !== undefined ? { reply } : {}),
    outcome: 'success',
    durationMs: 1200,
    ...extra
  }
}

function journalRow(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    body,
    sequence,
    observedAt: 1_000 + sequence,
    turnScope: { kind: 'turn', turnItemId: 'turn-1' }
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
    groupId: testGroup.id,
    createdAt: 1_700_000_000_000 + sequence * 60_000,
    text,
    author: { kind: 'owner' },
    turns: [],
    ...extra
  }
}

function botMessage(
  id: string,
  sequence: number,
  botId: string,
  botName: string,
  turns: BotGroupTurn[],
  extra: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  return {
    id,
    sequence,
    groupId: testGroup.id,
    createdAt: 1_700_000_000_000 + sequence * 60_000,
    text: '',
    author: { kind: 'bot', id: botId, name: botName },
    turns,
    ...extra
  }
}

const originalUnifiedTabs = useAppStore.getState().unifiedTabsByWorktree

beforeEach(() => {
  clearNativeChatComposerDraftsForTests()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  clearNativeChatComposerDraftsForTests()
  releaseNativeChatViewTabs([FIND_TAB.tabId])
  useAppStore.setState({ unifiedTabsByWorktree: originalUnifiedTabs })
})

describe('PR 2 CodeRabbit remediation regressions', () => {
  it('id=4891539577: replaces unedited automatic mention on non-empty and empty drafts, strips on cancel, and preserves user-authored mentions', () => {
    const scope = `bot-group:${testGroup.id}`
    let api: ReturnType<typeof useBotGroupReplyTarget> | null = null

    function Harness(): React.JSX.Element {
      const composerRef = useRef<NativeChatComposerHandle>({
        insertAgentReferences: () => false,
        focus: () => true,
        insertTypedText: () => false,
        acceptsText: () => true,
        appendText: () => {},
        handlePasteEvent: () => {},
        pasteFromClipboard: () => {},
        contains: () => false
      })
      api = useBotGroupReplyTarget({
        roomId: testGroup.id,
        group: testGroup,
        bots: testBots,
        composerRef
      })
      return <BotGroupReplyBanner target={api.replyTarget} onCancel={api.clearReplyTarget} />
    }

    render(<Harness />)

    // 1. Non-empty draft ("please check"): click Reply on Release Bot, then switch to Code Reviewer.
    writeNativeChatDraftCache(scope, 'please check')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-1',
        botId: 'bot-release',
        authorName: 'Release Bot',
        previewText: 'CI green'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Release Bot please check')

    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-2',
        botId: 'bot-reviewer',
        authorName: 'Code Reviewer',
        previewText: 'Lock issue'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Code Reviewer please check')

    // 2. Cancelling reply strips the unedited automatic mention and restores "please check".
    act(() => {
      api!.clearReplyTarget()
    })
    expect(readNativeChatDraftCache(scope)).toBe('please check')

    // 3. Empty draft: switch from Release Bot to Code Reviewer, then cancel back to empty.
    writeNativeChatDraftCache(scope, '')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-1',
        botId: 'bot-release',
        authorName: 'Release Bot',
        previewText: 'CI green'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Release Bot ')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-2',
        botId: 'bot-reviewer',
        authorName: 'Code Reviewer',
        previewText: 'Lock issue'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Code Reviewer ')
    act(() => {
      api!.clearReplyTarget()
    })
    expect(readNativeChatDraftCache(scope)).toBe('')

    // 4. User appends a user-authored mention in the body without editing the automatic prefix.
    writeNativeChatDraftCache(scope, 'please check')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-1',
        botId: 'bot-release',
        authorName: 'Release Bot',
        previewText: 'CI green'
      })
    })
    writeNativeChatDraftCache(scope, '@Release Bot please check cc @Test Runner')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-2',
        botId: 'bot-reviewer',
        authorName: 'Code Reviewer',
        previewText: 'Lock issue'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Code Reviewer please check cc @Test Runner')

    // 5. Once user edits the inserted mention itself, treat it as user-authored and do not replace it.
    writeNativeChatDraftCache(scope, '@Code Reviewer, please check cc @Test Runner')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-1',
        botId: 'bot-release',
        authorName: 'Release Bot',
        previewText: 'CI green'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Code Reviewer, please check cc @Test Runner')

    // 6. Manually typed @Release Bot is never replaced when clicking Reply on Code Reviewer.
    act(() => {
      api!.clearReplyTarget()
    })
    writeNativeChatDraftCache(scope, '@Release Bot please check')
    act(() => {
      api!.replyToMessage({
        messageId: 'm1',
        operationId: 'op-2',
        botId: 'bot-reviewer',
        authorName: 'Code Reviewer',
        previewText: 'Lock issue'
      })
    })
    expect(readNativeChatDraftCache(scope)).toBe('@Release Bot please check')
  })

  it('id=4891539471: counts a single bot-authored answer once instead of twice in reply navigation', async () => {
    let addBotReply: (() => void) | null = null

    function NavHarness(): React.JSX.Element {
      const [messages, setMessages] = useState<BotGroupMessage[]>([
        ownerMessage('root-1', 1, 'Initial topic'),
        ownerMessage('root-2', 2, 'Current visible topic')
      ])
      const scrollRef = useRef<HTMLDivElement>(null)
      addBotReply = () =>
        setMessages((prev) => [
          ...prev,
          botMessage(
            'bot-msg-1',
            3,
            'bot-reviewer',
            'Code Reviewer',
            [makeTurn('op-bot-1', 'bot-reviewer', 'Code Reviewer', 'Single merged bot answer.')],
            { displayPlacement: { kind: 'attach', messageId: 'root-1' } }
          )
        ])
      const forest = buildBotGroupThreadForest(messages)
      const nav = useBotGroupThreadNavigation({ roomId: 'nav-dedupe', forest, scrollRef })
      return (
        <TooltipProvider>
          <div ref={scrollRef} data-testid="dedupe-scroller">
            <BotGroupThreadTree
              forest={forest}
              hostId="local"
              groupId="nav-dedupe"
              tabId="tab-dedupe"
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

    const forestWithOneBotMsg = buildBotGroupThreadForest([
      ownerMessage('root-1', 1, 'Initial topic'),
      botMessage(
        'bot-msg-1',
        2,
        'bot-reviewer',
        'Code Reviewer',
        [makeTurn('op-bot-1', 'bot-reviewer', 'Code Reviewer', 'Single merged bot answer.')],
        { displayPlacement: { kind: 'attach', messageId: 'root-1' } }
      )
    ])
    expect(collectBotReplies(forestWithOneBotMsg)).toHaveLength(1)

    const { container } = render(<NavHarness />)
    const scroller = screen.getByTestId('dedupe-scroller')
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 760, 260))
    const root1 = container.querySelector<HTMLElement>('[data-thread-root="root-1"]')!
    vi.spyOn(root1, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -160, 760, 80))

    act(() => {
      addBotReply?.()
    })

    await waitFor(() => {
      const pill = container.querySelector('[data-bot-group-new-reply-pill]')
      expect(pill).not.toBeNull()
      // Count is 1, so there must be no "+1" extra-count badge.
      expect(pill?.textContent).not.toContain('+1')
    })
  })

  it('id=4891539529: resolves and scrolls to a merged primary turn target (turn:<op>) when clicking View', async () => {
    const scrollIntoViewMock = vi.fn()
    let finishPrimaryTurn: (() => void) | null = null

    function MergedTurnHarness(): React.JSX.Element {
      const [answered, setAnswered] = useState(false)
      const scrollRef = useRef<HTMLDivElement>(null)
      finishPrimaryTurn = () => setAnswered(true)
      const forest = buildBotGroupThreadForest([
        botMessage('bot-root', 1, 'bot-release', 'Release Bot', [
          makeTurn(
            'op-merged-primary',
            'bot-release',
            'Release Bot',
            answered ? 'Primary turn reply arrived.' : undefined
          )
        ]),
        ownerMessage('latest-topic', 2, 'Current visible topic')
      ])
      const nav = useBotGroupThreadNavigation({ roomId: 'nav-merged', forest, scrollRef })
      return (
        <TooltipProvider>
          <div ref={scrollRef} data-testid="merged-scroller">
            <BotGroupThreadTree
              forest={forest}
              hostId="local"
              groupId="nav-merged"
              tabId="tab-merged"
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

    const { container } = render(<MergedTurnHarness />)
    const scroller = screen.getByTestId('merged-scroller')
    const article = container.querySelector<HTMLElement>('[data-thread-node-id="bot-root"]')!
    expect(findThreadNodeElement(scroller, 'turn:op-merged-primary')).toBe(article)

    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 760, 260))
    vi.spyOn(article, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -180, 760, 80))
    article.scrollIntoView = scrollIntoViewMock

    act(() => {
      finishPrimaryTurn?.()
    })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'View' })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: 'View' }))

    await waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalledTimes(1)
      expect(article.getAttribute('data-thread-highlighted')).toBe('true')
    })
  })

  it('id=4891539541: suppresses quiet single-turn fromItems wakes while showing substantive replies and failures without duplicating PeerMetaBadge', () => {
    const quietItemMsg = botMessage(
      'msg-quiet-item',
      1,
      'bot-release',
      'Release Bot',
      [
        makeTurn('op-quiet-item', 'bot-release', 'Release Bot', undefined, {
          mailbox: true,
          frozenItems: [
            journalRow('turn-1', 0, {
              kind: 'turn',
              turnId: 'provider-1',
              state: 'completed',
              userItemId: 'mail',
              startedAt: 1_000,
              completedAt: 2_000,
              outcome: 'success'
            }),
            journalRow('mail', 1, {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Item ITEM-1 updated.' }]
            }),
            journalRow('answer', 2, {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'NO_REPLY' }]
            })
          ]
        })
      ],
      { fromItems: true }
    )

    const substantiveItemMsg = botMessage(
      'msg-substantive-item',
      2,
      'bot-reviewer',
      'Code Reviewer',
      [
        makeTurn('op-substantive-item', 'bot-reviewer', 'Code Reviewer', 'Found a real blocker.', {
          mailbox: true
        })
      ],
      { fromItems: true }
    )

    const failedItemMsg = botMessage(
      'msg-failed-item',
      3,
      'bot-tester',
      'Test Runner',
      [
        makeTurn('op-failed-item', 'bot-tester', 'Test Runner', undefined, {
          mailbox: true,
          error: 'Could not start item wake'
        })
      ],
      { fromItems: true }
    )

    const forest = buildBotGroupThreadForest([quietItemMsg, substantiveItemMsg, failedItemMsg])
    const { container } = render(
      <TooltipProvider>
        <BotGroupThreadTree
          forest={forest}
          hostId="local"
          groupId={testGroup.id}
          tabId="tab-quiet"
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
          onReplyToMessage={() => {}}
          onReplyToBot={() => {}}
          scrollMessageToTop={() => {}}
        />
      </TooltipProvider>
    )

    const quietArticle = container.querySelector('[data-thread-node-id="msg-quiet-item"]')!
    expect(quietArticle.querySelector('[data-group-turn]')).toBeNull()
    expect(quietArticle.querySelector('[data-group-peer-request]')).toBeNull()

    const substantiveArticle = container.querySelector(
      '[data-thread-node-id="msg-substantive-item"]'
    )!
    expect(substantiveArticle.querySelector('[data-group-turn]')).not.toBeNull()
    expect(substantiveArticle.textContent).toContain('Found a real blocker.')
    expect(substantiveArticle.querySelectorAll('[data-group-peer-request]')).toHaveLength(1)

    const failedArticle = container.querySelector('[data-thread-node-id="msg-failed-item"]')!
    expect(failedArticle.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not start item wake'
    )
    expect(failedArticle.querySelectorAll('[data-group-peer-request]')).toHaveLength(1)
  })

  it('id=4891539546: finds body text inside collapsed branches through Orca custom Find and reveals all collapsed ancestors', async () => {
    useAppStore.setState({
      unifiedTabsByWorktree: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Find view memory reads only tab id.
        [FIND_TAB.worktreeId]: [{ id: FIND_TAB.tabId } as Tab]
      }
    })
    // Simulate Chromium checkVisibility returning false beneath hidden="until-found".
    const origCheckVisibility = HTMLElement.prototype.checkVisibility
    HTMLElement.prototype.checkVisibility = function checkVisibilityStub() {
      return this.closest('[hidden]') === null
    }

    const revealFindMatch = vi.fn()
    const longPrefix =
      'Opening summary text that fills the entire 88 character preview line without mentioning the needle at all — '
    const messages = [
      ownerMessage('find-root', 1, `${longPrefix}outer wrapper`, {
        turns: [
          makeTurn('op-inner', 'bot-reviewer', 'Code Reviewer', `${longPrefix}nested branch`, {})
        ]
      }),
      ownerMessage('find-deep', 2, 'Deep hidden body containing unique_backfill_sentinel token.', {
        displayPlacement: { kind: 'attach', messageId: 'find-root', operationId: 'op-inner' }
      })
    ]
    const forest = buildBotGroupThreadForest(messages)
    const ownerRows = new Map<string, NativeChatMessage>(
      messages.map((message) => [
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

    function FindHarness(): React.JSX.Element {
      const rootRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef<NativeChatComposerHandle>(null)
      const listRef = useRef({ revealFindMatch })
      const find = useNativeChatFind(true, rootRef, composerRef, listRef)
      const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
        () => new Set(['find-root', 'turn:op-inner'])
      )
      const expandBranch = (branchId: string): void => {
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
          <div ref={rootRef}>
            <button type="button" onClick={() => find.open?.()}>
              Open Find
            </button>
            <div data-native-chat-scroll="">
              <div data-native-chat-transcript-column="">
                <BotGroupThreadTree
                  forest={forest}
                  hostId="local"
                  groupId={testGroup.id}
                  tabId={FIND_TAB.tabId}
                  isVisible
                  sessions={new Map()}
                  fileContexts={new Map()}
                  roomContext={null}
                  roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef }}
                  roomRows={new BotGroupTranscriptRows()}
                  ownerRows={ownerRows}
                  collapsedIds={collapsedIds}
                  onToggleCollapse={() => {}}
                  onExpandBranch={expandBranch}
                  onStop={() => {}}
                  onReplyToMessage={() => {}}
                  onReplyToBot={() => {}}
                  scrollMessageToTop={() => {}}
                />
              </div>
            </div>
            {find.isOpen ? <NativeChatFindBar find={find} isVisible /> : null}
          </div>
        </TooltipProvider>
      )
    }

    try {
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 600, 80, 14)
      )
      const { container } = render(
        <NativeChatViewTabContext value={FIND_TAB}>
          <FindHarness />
        </NativeChatViewTabContext>
      )

      // Both outer and inner branches start collapsed; needle is absent from both previews.
      expect(container.querySelectorAll('[data-thread-collapsed-pill]')).toHaveLength(2)
      for (const pill of container.querySelectorAll('[data-thread-collapsed-pill]')) {
        expect(pill.textContent).not.toContain('unique_backfill_sentinel')
      }

      fireEvent.click(screen.getByRole('button', { name: 'Open Find' }))
      const findInput = screen.getByRole('textbox', { name: 'Find in chat' })
      fireEvent.change(findInput, { target: { value: 'unique_backfill_sentinel' } })

      await waitFor(() => {
        expect(screen.getByRole('search').textContent).toContain('1/1')
        expect(container.querySelectorAll('[data-thread-collapsed-pill]')).toHaveLength(0)
        expect(container.querySelector('[hidden="until-found"]')).toBeNull()
        expect(revealFindMatch).toHaveBeenCalled()
      })
    } finally {
      HTMLElement.prototype.checkVisibility = origCheckVisibility
    }
  })

  it('id=4891539563: checks all arrivals for off-viewport replies so a visible newer reply does not mask an off-viewport older reply', async () => {
    let arriveBoth: (() => void) | null = null

    function DualArrivalHarness(): React.JSX.Element {
      const [arrived, setArrived] = useState(false)
      const scrollRef = useRef<HTMLDivElement>(null)
      arriveBoth = () => setArrived(true)
      const forest = buildBotGroupThreadForest([
        ownerMessage('older-topic', 1, 'Older off-viewport topic', {
          turns: [
            makeTurn(
              'op-older',
              'bot-release',
              'Release Bot',
              arrived ? 'Older off-viewport reply' : undefined
            )
          ]
        }),
        ownerMessage('visible-topic', 2, 'Current visible topic', {
          turns: [
            makeTurn(
              'op-visible',
              'bot-reviewer',
              'Code Reviewer',
              arrived ? 'Newer visible reply' : undefined
            )
          ]
        })
      ])
      const nav = useBotGroupThreadNavigation({ roomId: 'nav-dual', forest, scrollRef })
      return (
        <TooltipProvider>
          <div ref={scrollRef} data-testid="dual-scroller">
            <BotGroupThreadTree
              forest={forest}
              hostId="local"
              groupId="nav-dual"
              tabId="tab-dual"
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

    const { container } = render(<DualArrivalHarness />)
    const scroller = screen.getByTestId('dual-scroller')
    const olderTurn = container.querySelector<HTMLElement>('[data-thread-node-id="turn:op-older"]')!
    const visibleTurn = container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-visible"]'
    )!
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 760, 260))
    vi.spyOn(olderTurn, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -140, 760, 60))
    vi.spyOn(visibleTurn, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 760, 60))

    act(() => {
      arriveBoth?.()
    })

    await waitFor(() => {
      const pill = container.querySelector('[data-bot-group-new-reply-pill]')
      expect(pill).not.toBeNull()
      expect(pill?.textContent).toContain('Release Bot replied in "Older off-viewport topic"')
      expect(pill?.textContent).not.toContain('+1')
    })
  })

  it('id=4891539570: uses locale-aware CLDR plural keys for replyCount across en and ru catalogs', () => {
    const enThread: Record<string, string> = enLocale.bots.groups.thread
    expect(enThread.replyCount_one).toBe('{{count}} reply')
    expect(enThread.replyCount_other).toBe('{{count}} replies')
    expect(enThread.oneReply).toBeUndefined()
    expect(enThread.manyReplies).toBeUndefined()

    const ruThread: Record<string, string> = ruLocale.bots.groups.thread
    expect(ruThread.replyCount_one).toBeTruthy()
    expect(ruThread.replyCount_few).toBeTruthy()
    expect(ruThread.replyCount_many).toBeTruthy()
    expect(ruThread.replyCount_few).not.toBe(ruThread.replyCount_many)
  })

  it('id=4891595495: keeps BotGroupThreadTree fixture reply banner synced with parent Reply/Cancel actions', () => {
    const FixtureView = secondBotTurnReply.render
    const { container } = render(
      <TooltipProvider>
        <FixtureView />
      </TooltipProvider>
    )

    // Initial banner targets Code Reviewer.
    expect(container.querySelector('[data-bot-group-reply-banner]')?.textContent).toContain(
      'Replying to Code Reviewer:'
    )

    // Clicking Reply on Release Bot updates the banner live.
    const releaseTurn = container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-release-1"]'
    )!
    fireEvent.click(within(releaseTurn).getByRole('button', { name: /Reply to Release Bot/i }))
    expect(container.querySelector('[data-bot-group-reply-banner]')?.textContent).toContain(
      'Replying to Release Bot:'
    )

    // Clicking Cancel hides the banner, and clicking Reply on Code Reviewer restores it.
    fireEvent.click(screen.getByRole('button', { name: /Cancel reply/i }))
    expect(container.querySelector('[data-bot-group-reply-banner]')).toBeNull()

    const reviewerTurn = container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-reviewer-1"]'
    )!
    fireEvent.click(
      within(reviewerTurn).getAllByRole('button', { name: /Reply to Code Reviewer/i })[0]!
    )
    expect(container.querySelector('[data-bot-group-reply-banner]')?.textContent).toContain(
      'Replying to Code Reviewer:'
    )
  })
})
