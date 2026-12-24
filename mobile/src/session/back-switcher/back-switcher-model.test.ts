import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { BotComputerAnswer } from '../../bots/bot-link-host-reads'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { botHomeWorktreeId, hostBotsKey } from '../../bots/host-bots-read'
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
import { aggregateBackSwitcherBots, mergeBackSwitcherBots } from './back-switcher-bot-aggregation'
import {
  parseBackSwitcherBotsSnapshot,
  serializeBackSwitcherBotsSnapshot
} from './back-switcher-bots-snapshot'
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
    notifications: overrides.notifications ?? {
      needsPermission: false,
      taskComplete: false,
      couldNotFinish: false
    },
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
  }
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

    it('aggregates bots across multiple directly paired hosts and relayed servers, deduplicates twins, and never truncates 12+ bots', () => {
      const macBots = [
        makeBot({ id: 'mac-claude', name: 'Local Coding Claude', updatedAt: 1000 }),
        makeBot({ id: 'mac-central', name: 'Central Command', updatedAt: 2000 }),
        makeBot({ id: 'mac-hermes', name: 'Local Hermes', updatedAt: 3000 }),
        ...Array.from({ length: 7 }, (_, i) =>
          makeBot({ id: `mac-extra-${i}`, name: `Mac Bot ${i + 1}`, updatedAt: 100 + i })
        )
      ]
      const haBots = [
        makeBot({ id: 'ha-coord', name: 'Orca Coordinator', updatedAt: 4000 }),
        makeBot({ id: 'ha-homelab', name: 'Homelab Expert', updatedAt: 3500 }),
        makeBot({ id: 'ha-ops', name: 'Home Assistant Ops', updatedAt: 2500 }),
        makeBot({ id: 'ha-net', name: 'Network Watch', updatedAt: 1500 })
      ]
      const relayOnlyBots = [makeBot({ id: 'rel-build', name: 'Build Runner', updatedAt: 500 })]

      const botsRead = (bots: PhoneBot[], needsYou: Record<string, number> = {}) =>
        ({
          kind: 'bots',
          bots,
          hideBotCreated: false,
          view: DEFAULT_BOT_SIDEBAR_VIEW,
          enabled: true,
          takesCreate: true,
          takesTemplates: true,
          waits: {},
          needsYou
        }) as const

      const answers: BotComputerAnswer[] = [
        // Directly paired Mac Studio
        {
          key: hostBotsKey('host-mac'),
          pairedHostId: 'host-mac',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-mac',
          answer: botsRead(macBots, { 'mac-central': 1 })
        },
        // Mac Studio also relays orca-ha (duplicate of directly paired orca-ha) and a relay-only server
        {
          key: hostBotsKey('host-mac', 'runtime:orca-ha'),
          pairedHostId: 'host-mac',
          executionHost: 'runtime:orca-ha',
          serverLabel: 'orca-ha',
          installationId: 'inst-ha',
          answer: botsRead(haBots)
        },
        {
          key: hostBotsKey('host-mac', 'runtime:buildbox'),
          pairedHostId: 'host-mac',
          executionHost: 'runtime:buildbox',
          serverLabel: 'buildbox',
          installationId: 'inst-buildbox',
          answer: botsRead(relayOnlyBots)
        },
        // Directly paired orca-ha, which also relays Mac Studio (without installationId to test fallback dedupe too)
        {
          key: hostBotsKey('host-ha'),
          pairedHostId: 'host-ha',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-ha',
          answer: botsRead(haBots)
        },
        {
          key: hostBotsKey('host-ha', 'runtime:mac-studio'),
          pairedHostId: 'host-ha',
          executionHost: 'runtime:mac-studio',
          serverLabel: 'Mac Studio',
          answer: botsRead(macBots)
        }
      ]

      const hostNamesById = new Map([
        ['host-mac', 'Mac Studio'],
        ['host-ha', 'orca-ha']
      ])

      const aggregated = aggregateBackSwitcherBots({
        answers,
        hostNamesById,
        currentHostId: 'host-ha'
      })

      // 10 Mac Studio + 4 orca-ha + 1 buildbox = 15 bots, zero duplicates, zero truncation.
      expect(aggregated).toHaveLength(15)
      const byName = new Map(aggregated.map((entry) => [entry.bot.name, entry]))
      expect(byName.get('Local Coding Claude')?.place).toEqual({
        pairedHostId: 'host-mac',
        executionHost: LOCAL_EXECUTION_HOST_ID
      })
      expect(byName.get('Local Coding Claude')?.hostLabel).toBe('Mac Studio')
      expect(byName.get('Orca Coordinator')?.place).toEqual({
        pairedHostId: 'host-ha',
        executionHost: LOCAL_EXECUTION_HOST_ID
      })
      expect(byName.get('Orca Coordinator')?.hostLabel).toBe('orca-ha')
      expect(byName.get('Build Runner')?.place).toEqual({
        pairedHostId: 'host-mac',
        executionHost: 'runtime:buildbox'
      })
      expect(byName.get('Build Runner')?.hostLabel).toBe('buildbox')

      // Build sections while viewing a chat on orca-ha: all 15 bots appear, only the active orca-ha bot isCurrent.
      const sections = buildBackSwitcherSections({
        hostId: 'host-ha',
        bots: aggregated,
        worktrees: [],
        currentWorktreeId: botHomeWorktreeId(haBots[0]!),
        currentExecutionHost: LOCAL_EXECUTION_HOST_ID,
        now: 10_000
      })

      expect(sections).toHaveLength(1)
      expect(sections[0]?.id).toBe('bots')
      expect(sections[0]?.items).toHaveLength(15)
      const titles = sections[0]?.items.map((item) => item.title) ?? []
      expect(titles).toContain('Local Coding Claude')
      expect(titles).toContain('Central Command')
      expect(titles).toContain('Local Hermes')
      expect(titles).toContain('Orca Coordinator')
      expect(titles).toContain('Homelab Expert')
      expect(titles).toContain('Build Runner')

      const currentItems = sections[0]?.items.filter((item) => item.isCurrent) ?? []
      expect(currentItems.map((item) => item.title)).toEqual(['Orca Coordinator'])
      expect(sections[0]?.items.find((item) => item.title === 'Central Command')?.subtitle).toBe(
        'Needs you · Mac Studio'
      )
      expect(
        sections[0]?.items.find((item) => item.title === 'Local Coding Claude')?.subtitle
      ).toBe('Mac Studio')
    })

    it('round-trips the mirrored multi-host snapshot and merges live single-host bots without duplicates', () => {
      const macClaude = makeBot({ id: 'mac-claude', name: 'Local Coding Claude', updatedAt: 5000 })
      const haCoord = makeBot({ id: 'ha-coord', name: 'Orca Coordinator', updatedAt: 4000 })
      const serialized = serializeBackSwitcherBotsSnapshot([
        {
          kind: 'bot',
          key: 'k1',
          placeKey: 'host-mac:local',
          computerKey: 'host-mac\nlocal',
          pairedHostId: 'host-mac',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          hostLabel: 'Mac Studio',
          title: macClaude.name,
          preview: '',
          age: null,
          unread: false,
          needsYou: 0,
          activityAt: 5000,
          bot: macClaude,
          dot: null,
          line: null,
          asking: false
        },
        {
          kind: 'bot',
          key: 'k2',
          placeKey: 'host-ha:local',
          computerKey: 'host-ha\nlocal',
          pairedHostId: 'host-ha',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          hostLabel: 'orca-ha',
          title: haCoord.name,
          preview: '',
          age: null,
          unread: false,
          needsYou: 1,
          activityAt: 4000,
          bot: haCoord,
          dot: 'working',
          line: null,
          asking: false
        }
      ])
      expect(serialized).not.toBeNull()
      const snapshotBots = parseBackSwitcherBotsSnapshot(serialized)
      expect(snapshotBots).toHaveLength(2)

      // Embedded WKWebView on orca-ha only sees live orca-ha bots (e.g. fresh needsYou=3),
      // while Mac Studio's Local Coding Claude comes from the mirrored Home snapshot.
      const liveHaBots: BackSwitcherBotSource[] = [
        {
          bot: haCoord,
          place: { pairedHostId: 'host-ha', executionHost: LOCAL_EXECUTION_HOST_ID },
          needsYouCount: 3,
          status: 'working'
        }
      ]
      const merged = mergeBackSwitcherBots(liveHaBots, snapshotBots, 'host-ha')
      expect(merged).toHaveLength(2)
      const byName = new Map(merged.map((entry) => [entry.bot.name, entry]))
      expect(byName.get('Local Coding Claude')?.place).toEqual({
        pairedHostId: 'host-mac',
        executionHost: LOCAL_EXECUTION_HOST_ID
      })
      expect(byName.get('Local Coding Claude')?.hostLabel).toBe('Mac Studio')
      // Live needsYou=3 wins over snapshot needsYou=1, while preserving hostLabel='orca-ha'.
      expect(byName.get('Orca Coordinator')?.needsYouCount).toBe(3)
      expect(byName.get('Orca Coordinator')?.hostLabel).toBe('orca-ha')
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
