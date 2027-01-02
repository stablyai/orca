// What leaves the app for the widget's shared storage, and how old answers are told from live ones.
import { describe, expect, it } from 'vitest'
import { phoneBotSchema } from '../../bots/core/host-bots-operations'
import type { HomeBotRow } from '../bots/home-bot-rows'
import {
  type HomeWslHostRows,
  homeWslHosts,
  pickHomeWslHosts,
  withUnreadRelayedHosts
} from '../home-wsl-host-agents'
import {
  botWidgetSnapshotChanged,
  buildBotWidgetSnapshot,
  EMPTY_BOT_WIDGET_SNAPSHOT,
  type BotWidgetSource
} from './bot-widget-snapshot'
import { buildBotWidgetTimeline } from './bot-widget-timeline'

const NOON = new Date(2026, 11, 22, 12, 0).getTime()
const MINUTE = 60_000

type RowFacts = {
  host?: string
  name?: string
  dot?: 'working' | 'permission' | 'active' | null
  needsYou?: number
  itemsNeedingYou?: number
  activityAt?: number
  offline?: true
}

function row(id: string, facts: RowFacts = {}): HomeBotRow {
  const host = facts.host ?? 'mac'
  return {
    kind: 'bot',
    key: `${host}\nlocal\nbot:${id}`,
    placeKey: `${host}\nlocal`,
    computerKey: `${host}\nlocal`,
    pairedHostId: host,
    executionHost: 'local',
    hostLabel: `${host} label`,
    title: facts.name ?? id,
    bot: phoneBotSchema.parse({
      id,
      name: id,
      folder: id,
      folderWorkspaceId: id,
      agent: 'claude',
      paused: false,
      avatar: null,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      linear: null,
      github: null,
      google: false
    }),
    dot: facts.dot === undefined ? 'active' : facts.dot,
    line: null,
    asking: false,
    preview: 'SECRET chat text for ann@example.com',
    age: null,
    unread: false,
    itemsNeedingYou: facts.itemsNeedingYou,
    needsYou: facts.needsYou ?? facts.itemsNeedingYou ?? 0,
    activityAt: facts.activityAt ?? 0,
    ...(facts.offline ? { offline: true } : {})
  }
}

function source(
  rows: HomeBotRow[],
  hosts: Record<
    string,
    {
      mode: 'live' | 'pending' | 'offline'
      readAt?: number
      agentsAt?: number
      agents?: false
      failed?: true
    }
  >
): BotWidgetSource {
  return {
    bots: {
      rows,
      computers: Object.entries(hosts).map(([id, { mode, readAt = NOON, failed }]) => ({
        key: id.includes('\n') ? id : `${id}\nlocal`,
        pairedHostId: id,
        executionHost: 'local',
        readAt,
        answer: { kind: failed ? 'unreadable' : 'no-capability' },
        mode
      }))
    },
    worktreeInfo: Object.fromEntries(
      Object.entries(hosts).map(([id, { agents, readAt = NOON, agentsAt = readAt }]) => [
        id,
        {
          hostId: id,
          totalWorktrees: 0,
          activeCount: 0,
          countsProvenAt: agentsAt,
          ...(agents === false ? {} : { agents: [] })
        }
      ])
    )
  }
}

const build = (input: BotWidgetSource, previous = EMPTY_BOT_WIDGET_SNAPSHOT) =>
  buildBotWidgetSnapshot(input, previous)
const states = (snapshot: ReturnType<typeof build>) =>
  snapshot.bots.map((bot) => [bot.botId, bot.state, bot.offline, bot.seenAt])

describe('bot widget snapshot', () => {
  it('puts bots that need you first, then the most recently active', () => {
    const snapshot = build(
      source(
        [
          row('quiet', { activityAt: 1 }),
          row('busy', { dot: 'working', activityAt: 9 }),
          row('asks', { needsYou: 2, activityAt: 0 })
        ],
        { mac: { mode: 'live' } }
      )
    )
    expect(states(snapshot)).toEqual([
      ['asks', 'needsYou', false, NOON],
      ['busy', 'working', false, NOON],
      ['quiet', 'idle', false, NOON]
    ])
  })

  it('writes no chat text or email, and no null, which UserDefaults rejects', () => {
    const snapshot = build(source([row('a')], { mac: { mode: 'live' } }))
    const written = JSON.stringify(
      buildBotWidgetTimeline({ snapshot, now: NOON, intlLocale: 'en', t: (_key, text) => text })
    )
    expect(written).toContain('orca://bot/a')
    expect(written).not.toMatch(/SECRET|@example|null/)
  })

  it('keeps the last state and its time until the computer answers again', () => {
    const before = build(source([row('a', { dot: 'working' })], { mac: { mode: 'live' } }))
    const later = NOON + 60 * MINUTE
    const kept = [['a', 'working', false, NOON]]
    // Reconnecting with a kept row, before any row is read, and with its agents still unread.
    expect(
      states(build(source([row('a', { dot: null })], { mac: { mode: 'pending' } }), before))
    ).toEqual(kept)
    expect(states(build(source([], { mac: { mode: 'pending' } }), before))).toEqual(kept)
    expect(
      states(
        build(source([row('a')], { mac: { mode: 'live', readAt: later, agents: false } }), before)
      )
    ).toEqual(kept)
    expect(
      states(
        build(
          source([row('a', { dot: null, offline: true })], { mac: { mode: 'offline' } }),
          before
        )
      )
    ).toEqual([['a', 'working', true, NOON]])
  })

  it('uses bot-list attention while the agent read is pending', () => {
    const before = build(source([row('a')], { mac: { mode: 'live' } }))
    const later = NOON + MINUTE
    const next = source(
      [
        row('a', { itemsNeedingYou: 1 }),
        row('b', { itemsNeedingYou: 1 }),
        row('c', { needsYou: 1 })
      ],
      { mac: { mode: 'live', readAt: later, agents: false } }
    )
    expect(states(build(next, before))).toEqual([
      ['a', 'needsYou', false, later],
      ['b', 'needsYou', false, later]
    ])
  })

  it('dates a state by the older of its bot list and agent reads', () => {
    const later = NOON + 20 * MINUTE
    const asks = [row('a', { needsYou: 1 })]
    const oldList = build(source(asks, { mac: { mode: 'live', readAt: NOON, agentsAt: later } }))
    const oldAgents = build(source(asks, { mac: { mode: 'live', readAt: later, agentsAt: NOON } }))
    expect([states(oldList), states(oldAgents)]).toEqual([
      [['a', 'needsYou', false, NOON]],
      [['a', 'needsYou', false, NOON]]
    ])
    const [now] = buildBotWidgetTimeline({
      snapshot: oldList,
      now: later,
      intlLocale: 'en',
      t: (_key, text) => text
    })
    expect(now.props.bots[0].status).toBe('Needed you')
  })

  it('drops a bot once its computer answers without it', () => {
    const before = build(source([row('a'), row('b')], { mac: { mode: 'live' } }))
    expect(states(build(source([row('b')], { mac: { mode: 'live' } }), before))).toEqual([
      ['b', 'idle', false, NOON]
    ])
    const failed = source([], { mac: { mode: 'live', failed: true } })
    expect(states(build(failed, before))).toEqual(states(before))
  })

  it("goes by the bot's own server, not the computer that reaches it", () => {
    const server = 'mac\nserver'
    const relayed = { ...row('a'), computerKey: server }
    const before = build(source([relayed], { mac: { mode: 'live' }, [server]: { mode: 'live' } }))
    const after = (hosts: Parameters<typeof source>[1]) => build(source([], hosts), before).bots
    expect(after({ mac: { mode: 'live' }, [server]: { mode: 'pending' } })).toHaveLength(1)
    expect(after({ mac: { mode: 'pending' }, [server]: { mode: 'live' } })).toHaveLength(0)
    expect(after({ mac: { mode: 'live' } })).toHaveLength(0)
  })

  it("does not call a relayed bot idle before its server's agents are read", () => {
    const key = 'mac\nruntime:server'
    const relayed = (dot: 'working' | 'active', needsYou = 0) =>
      ({
        ...row('a', { dot, itemsNeedingYou: needsYou }),
        computerKey: key,
        executionHost: 'runtime:server'
      }) as const
    const hosts = (readAt: number) =>
      ({ mac: { mode: 'live', readAt }, [key]: { mode: 'live', readAt } }) as const
    const before = build(source([relayed('working')], hosts(NOON)))
    const later = NOON + MINUTE
    const next = source([relayed('active')], hosts(later))
    const available = homeWslHosts(
      [
        {
          hostId: 'runtime:server',
          label: 'Server',
          health: 'available',
          relay: 'ready',
          rowChanges: true
        }
      ],
      true
    )
    const servers = {
      hasRoster: true,
      relaysThreads: true,
      available,
      stores: { ownInstallationId: 'mac', servers: available }
    }
    const after = (reads: Record<string, typeof servers>, rows: HomeWslHostRows | undefined) =>
      states(
        build(
          {
            ...next,
            worktreeInfo: withUnreadRelayedHosts(
              next.worktreeInfo,
              reads,
              pickHomeWslHosts(['mac'], reads),
              [rows]
            )
          },
          before
        )
      )
    expect(after({}, undefined)).toEqual([['a', 'working', false, NOON]])
    expect(after({ mac: servers }, undefined)).toEqual([['a', 'working', false, NOON]])
    expect(after({ mac: servers }, { worktrees: [], writesSeen: 0 })).toEqual([
      ['a', 'idle', false, later]
    ])
    next.bots.rows = [relayed('active', 1)]
    expect(after({ mac: servers }, undefined)).toEqual([['a', 'needsYou', false, later]])
  })

  it('keeps one entry and its pick when a computer is reached another way', () => {
    const onInstall = (input: BotWidgetSource, key: string): BotWidgetSource => ({
      ...input,
      bots: {
        ...input.bots,
        computers: input.bots.computers.map((entry) =>
          entry.key === key ? { ...entry, installationId: 'install-1' } : entry
        )
      }
    })
    const direct = source([row('a', { name: 'Builder' }), row('b')], { mac: { mode: 'live' } })
    const stored = build(direct)
    const before = build(onInstall(direct, 'mac\nlocal'), stored)
    expect(botWidgetSnapshotChanged(stored, before)).toBe(true)
    const relay = 'pc\nserver'
    const viaRelay = {
      ...row('a', { name: 'Builder', host: 'pc' }),
      key: 'install:install-1\nbot:a',
      computerKey: relay
    }
    const other = row('a', { name: 'Builder', host: 'pc' })
    const hosts = (mode: 'live' | 'pending') =>
      ({ pc: { mode: 'live' }, [relay]: { mode } }) as const
    const picks = (snapshot: ReturnType<typeof build>) =>
      snapshot.bots.map((bot) => [bot.key, bot.pick])
    const live = build(onInstall(source([viaRelay, other], hosts('live')), relay), before)
    // Another computer's bot with the same id stays apart; `b` is gone, as its computer answered without it.
    expect(picks(live)).toEqual([
      ['install:install-1\nbot:a', 'Builder'],
      ['pc\nlocal\nbot:a', 'Builder (pc label)']
    ])
    const kept = build(onInstall(source([viaRelay], hosts('pending')), relay), before)
    expect(picks(kept).sort()).toEqual([
      ['install:install-1\nbot:a', 'Builder'],
      ['mac\nlocal\nbot:b', 'b']
    ])
  })

  it('gives each bot its own pick and keeps it through a rename', () => {
    const hosts = { mac: { mode: 'live' }, pc: { mode: 'live' } } as const
    const before = build(
      source(
        [
          row('a', { name: 'Builder' }),
          row('b', { name: 'Builder', host: 'pc' }),
          row('c', { name: 'Automatic' })
        ],
        hosts
      )
    )
    const picks = (snapshot: ReturnType<typeof build>) =>
      Object.fromEntries(snapshot.bots.map((bot) => [bot.botId, bot.pick]))
    const expected = { a: 'Builder', b: 'Builder (pc label)', c: 'Automatic (mac label)' }
    expect(picks(before)).toEqual(expected)
    const renamed = build(
      source(
        [
          row('b', { name: 'Shipper', host: 'pc' }),
          row('c', { name: 'Automatic' }),
          row('a', { name: 'Fixer' })
        ],
        hosts
      ),
      before
    )
    expect(picks(renamed)).toEqual(expected)
  })

  it('counts a state or a later answer as a change, not a re-read within the minute', () => {
    const at = (readAt: number, dot: 'working' | 'active' = 'active') =>
      build(source([row('a', { dot })], { mac: { mode: 'live', readAt } }))
    expect(botWidgetSnapshotChanged(at(NOON), at(NOON + 30_000))).toBe(false)
    expect(botWidgetSnapshotChanged(at(NOON), at(NOON + MINUTE))).toBe(true)
    expect(botWidgetSnapshotChanged(at(NOON), at(NOON, 'working'))).toBe(true)
  })
})

describe('bot widget timeline', () => {
  it('stops wording a state as current 15 minutes after the last answer, with the app closed', () => {
    const snapshot = build(
      source([row('a', { dot: 'working' })], { mac: { mode: 'live', readAt: NOON } })
    )
    const entries = buildBotWidgetTimeline({
      snapshot,
      now: NOON,
      intlLocale: 'en',
      t: (_key, text) => text
    })
    expect(entries.map(({ date, props }) => [date.getTime(), props.bots[0].status])).toEqual([
      [NOON, 'Working'],
      [NOON + 15 * MINUTE + 1, 'Was working'],
      [new Date(2026, 11, 23).getTime(), 'Was working'],
      [new Date(2026, 11, 29).getTime(), 'Was working'],
      [new Date(2027, 0, 1).getTime(), 'Was working']
    ])
  })
})
