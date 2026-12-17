import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import {
  BACK_SWITCHER_LIST_VERTICAL_PADDING,
  BACK_SWITCHER_MAX_SCROLL_SPEED,
  BACK_SWITCHER_MIN_SCROLL_SPEED,
  BACK_SWITCHER_ROW_HEIGHT,
  BACK_SWITCHER_SECTION_HEADER_HEIGHT,
  buildBackSwitcherLayout,
  computeEdgeAutoScrollVelocity,
  computePopoverFrame,
  hitTestBackSwitcherRow
} from './back-switcher-geometry'
import { buildBackSwitcherSections, type BackSwitcherBotSource } from './back-switcher-sections'

function makeBot(overrides: Partial<PhoneBot> & { id: string; name: string }): PhoneBot {
  return {
    id: overrides.id,
    name: overrides.name,
    folder: overrides.folder ?? overrides.id,
    folderWorkspaceId: overrides.folderWorkspaceId ?? `fw_${overrides.id}`,
    avatar: overrides.avatar ?? null,
    avatarColor: overrides.avatarColor,
    avatarOutfit: overrides.avatarOutfit,
    paused: overrides.paused ?? false,
    agent: overrides.agent ?? 'claude',
    launch: overrides.launch,
    notifications: overrides.notifications ?? { mode: 'mentions' },
    members: overrides.members ?? [],
    slack: overrides.slack,
    slackApps: overrides.slackApps,
    linear: overrides.linear,
    linearWorkspaces: overrides.linearWorkspaces,
    github: overrides.github,
    google: overrides.google,
    lookAround: overrides.lookAround,
    tidyUp: overrides.tidyUp,
    itemsStale: overrides.itemsStale,
    cancelledWaits: overrides.cancelledWaits,
    chatSessionId: overrides.chatSessionId,
    offerAnswers: overrides.offerAnswers,
    acceptedOffers: overrides.acceptedOffers,
    sharedFrom: overrides.sharedFrom,
    createdAt: overrides.createdAt ?? 1000,
    updatedAt: overrides.updatedAt ?? 1000
  } as PhoneBot
}

function makeWorktree(overrides: Partial<Worktree> & { worktreeId: string }): Worktree {
  return {
    repoId: overrides.repoId ?? 'repo-1',
    repo: overrides.repo ?? 'orca',
    branch: overrides.branch ?? 'main',
    displayName: overrides.displayName ?? overrides.worktreeId,
    path: overrides.path ?? `/tmp/${overrides.worktreeId}`,
    liveTerminalCount: overrides.liveTerminalCount ?? 0,
    hasAttachedPty: overrides.hasAttachedPty ?? false,
    unread: overrides.unread ?? false,
    isPinned: overrides.isPinned ?? false,
    linkedPR: overrides.linkedPR ?? null,
    ...overrides
  }
}

describe('back-switcher-model', () => {
  describe('buildBackSwitcherSections', () => {
    it('groups bots and active threads, sorts by urgency, includes relayed bots, and deduplicates bot homes', () => {
      const now = 10_000
      const botIdle = makeBot({ id: 'b-idle', name: 'Idle Bot', updatedAt: 5000 })
      const botWorking = makeBot({ id: 'b-work', name: 'Worker Bot', updatedAt: 2000 })
      const botNeeds = makeBot({ id: 'b-need', name: 'Coordinator', updatedAt: 1000 })
      const botPaused = makeBot({
        id: 'b-pause',
        name: 'Paused Bot',
        paused: true,
        updatedAt: 9000
      })
      const botRelayed = makeBot({ id: 'b-remote', name: 'HA Bot', updatedAt: 4000 })

      const bots: BackSwitcherBotSource[] = [
        { bot: botIdle, place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID } },
        {
          bot: botWorking,
          place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID },
          status: 'working'
        },
        {
          bot: botNeeds,
          place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID },
          needsYouCount: 2
        },
        { bot: botPaused, place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID } },
        {
          bot: botRelayed,
          place: { pairedHostId: 'h1', executionHost: 'runtime:orca-ha' },
          hostLabel: 'orca-ha',
          status: 'working'
        }
      ]

      const botHomeWt = makeWorktree({
        worktreeId: botHomeWorktreeId(botNeeds),
        displayName: 'Coordinator Home',
        lastActivityAt: 9999
      })
      const activeThread = makeWorktree({
        worktreeId: 'wt-active',
        displayName: 'Back Switcher',
        repo: 'orca',
        lastActivityAt: 8000,
        liveTerminalCount: 1
      })
      const archivedThread = makeWorktree({
        worktreeId: 'wt-archived',
        displayName: 'Old Archived',
        isArchived: true,
        lastActivityAt: 9500
      })

      const sections = buildBackSwitcherSections({
        hostId: 'h1',
        bots,
        worktrees: [botHomeWt, activeThread, archivedThread],
        currentWorktreeId: botHomeWorktreeId(botNeeds),
        currentExecutionHost: LOCAL_EXECUTION_HOST_ID,
        now
      })

      expect(sections).toHaveLength(2)
      expect(sections[0]?.id).toBe('bots')
      expect(sections[0]?.items.map((item) => item.title)).toEqual([
        'Coordinator',
        'HA Bot',
        'Worker Bot',
        'Idle Bot',
        'Paused Bot'
      ])
      expect(sections[0]?.items[0]?.isCurrent).toBe(true)
      expect(sections[0]?.items[0]?.needsYouCount).toBe(2)
      expect(sections[0]?.items[1]?.subtitle).toBe('Working · orca-ha')

      expect(sections[1]?.id).toBe('threads')
      // Bot home worktree and archived worktree are excluded from Active Threads.
      expect(
        sections[1]?.items.map((item) => (item.kind === 'thread' ? item.worktreeId : null))
      ).toEqual(['wt-active'])
    })
  })

  describe('computePopoverFrame', () => {
    it('anchors cleanly to the left of the right Duo rail on folded cover width', () => {
      const frame = computePopoverFrame({
        backFrame: { left: 400, top: 150, size: 36 },
        strip: { side: 'right', width: 84, top: 0, bottom: 34, height: 644 },
        windowWidth: 466,
        windowHeight: 678,
        insets: { top: 0, right: 84, bottom: 34, left: 0 },
        contentHeight: 500
      })
      expect(frame.left + frame.width).toBeLessThanOrEqual(400)
      expect(frame.left).toBeGreaterThanOrEqual(12)
      expect(frame.top).toBeGreaterThanOrEqual(12)
      expect(frame.top + frame.height).toBeLessThanOrEqual(678 - 34)
      expect(frame.height).toBeLessThanOrEqual(Math.round(678 * 0.56))
    })

    it('anchors to the right of a left-side Duo rail', () => {
      const frame = computePopoverFrame({
        backFrame: { left: 24, top: 200, size: 36 },
        strip: { side: 'left', width: 84, top: 0, bottom: 34, height: 644 },
        windowWidth: 951,
        windowHeight: 669,
        insets: { top: 0, right: 0, bottom: 34, left: 84 },
        contentHeight: 220
      })
      expect(frame.left).toBeGreaterThanOrEqual(24 + 36)
      expect(frame.height).toBe(220)
    })
  })

  describe('hitTestBackSwitcherRow', () => {
    it('returns the exact row under the pointer accounting for scrollOffset and ignores headers/outside', () => {
      const sections = buildBackSwitcherSections({
        hostId: 'h1',
        bots: [
          {
            bot: makeBot({ id: 'b1', name: 'Bot 1' }),
            place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID }
          },
          {
            bot: makeBot({ id: 'b2', name: 'Bot 2' }),
            place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID }
          },
          {
            bot: makeBot({ id: 'b3', name: 'Bot 3' }),
            place: { pairedHostId: 'h1', executionHost: LOCAL_EXECUTION_HOST_ID }
          }
        ],
        worktrees: [],
        currentWorktreeId: undefined,
        currentExecutionHost: undefined,
        now: 1000
      })
      const layout = buildBackSwitcherLayout(sections)
      const popoverFrame = { left: 100, top: 100, width: 260, height: 140, maxHeight: 140 }

      // Outside popover (e.g. still on Back button at x=410)
      expect(
        hitTestBackSwitcherRow({
          pointerX: 410,
          pointerY: 140,
          popoverFrame,
          scrollOffset: 0,
          entries: layout.entries
        })
      ).toBeNull()

      // Over section header
      expect(
        hitTestBackSwitcherRow({
          pointerX: 150,
          pointerY: 100 + BACK_SWITCHER_LIST_VERTICAL_PADDING + 10,
          popoverFrame,
          scrollOffset: 0,
          entries: layout.entries
        })
      ).toBeNull()

      // Over Bot 1 at scrollOffset = 0
      const firstRowCenterY =
        100 +
        BACK_SWITCHER_LIST_VERTICAL_PADDING +
        BACK_SWITCHER_SECTION_HEADER_HEIGHT +
        BACK_SWITCHER_ROW_HEIGHT / 2
      expect(
        hitTestBackSwitcherRow({
          pointerX: 150,
          pointerY: firstRowCenterY,
          popoverFrame,
          scrollOffset: 0,
          entries: layout.entries
        })?.title
      ).toBe('Bot 1')

      // Same screen pointerY, scrolled down by 1 row height -> now hits Bot 2!
      expect(
        hitTestBackSwitcherRow({
          pointerX: 150,
          pointerY: firstRowCenterY,
          popoverFrame,
          scrollOffset: BACK_SWITCHER_ROW_HEIGHT,
          entries: layout.entries
        })?.title
      ).toBe('Bot 2')
    })
  })

  describe('computeEdgeAutoScrollVelocity', () => {
    const popoverFrame = { left: 100, top: 100, width: 260, height: 300, maxHeight: 300 }

    it('returns 0 when list does not overflow or pointer is in the middle dead zone', () => {
      expect(
        computeEdgeAutoScrollVelocity({
          pointerX: 200,
          pointerY: 390,
          popoverFrame,
          scrollOffset: 0,
          maxScrollOffset: 0
        })
      ).toBe(0)

      expect(
        computeEdgeAutoScrollVelocity({
          pointerX: 200,
          pointerY: 250,
          popoverFrame,
          scrollOffset: 50,
          maxScrollOffset: 200
        })
      ).toBe(0)
    })

    it('scrolls downward in bottom edge zone and ramps faster nearer the edge', () => {
      const gentle = computeEdgeAutoScrollVelocity({
        pointerX: 200,
        pointerY: 370,
        popoverFrame,
        scrollOffset: 0,
        maxScrollOffset: 200
      })
      const fast = computeEdgeAutoScrollVelocity({
        pointerX: 200,
        pointerY: 399,
        popoverFrame,
        scrollOffset: 0,
        maxScrollOffset: 200
      })
      expect(gentle).toBeGreaterThanOrEqual(BACK_SWITCHER_MIN_SCROLL_SPEED)
      expect(fast).toBeGreaterThan(gentle)
      expect(fast).toBeLessThanOrEqual(BACK_SWITCHER_MAX_SCROLL_SPEED)

      // Stops at maxScrollOffset
      expect(
        computeEdgeAutoScrollVelocity({
          pointerX: 200,
          pointerY: 399,
          popoverFrame,
          scrollOffset: 200,
          maxScrollOffset: 200
        })
      ).toBe(0)
    })

    it('scrolls upward in top edge zone and stops at scrollOffset 0', () => {
      const up = computeEdgeAutoScrollVelocity({
        pointerX: 200,
        pointerY: 105,
        popoverFrame,
        scrollOffset: 80,
        maxScrollOffset: 200
      })
      expect(up).toBeLessThan(-BACK_SWITCHER_MIN_SCROLL_SPEED)

      expect(
        computeEdgeAutoScrollVelocity({
          pointerX: 200,
          pointerY: 105,
          popoverFrame,
          scrollOffset: 0,
          maxScrollOffset: 200
        })
      ).toBe(0)
    })
  })
})
