import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useState } from 'react'
import { List } from 'lucide-react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BotAvatar } from '../../bots/BotAvatar'
import { BotItemEditDialog } from '../../bots/items/BotItemEditDialog'
import { BotItemStatusIcon } from '../../bots/items/BotItemStatusIcon'
import { BotTasksCreateDialog } from './BotTasksCreateDialog'
import { BotTasksFilterBar } from './BotTasksFilterBar'
import { BotTasksHeader } from './BotTasksHeader'
import { BotTasksListRow } from './BotTasksListRow'
import {
  countBotTasksByStatus,
  dedupeAndSortBotTasks,
  filterBotTasks,
  groupBotTasks,
  INITIAL_BOT_TASKS_FILTER,
  type BotTaskEntry
} from './bot-tasks-filtering'

const NOW = Date.parse('2026-12-18T16:00:00Z')

const BOT_STUDIO = makeTestBot({
  id: 'bot-studio',
  name: 'Builder Bot',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'ws-studio',
  agent: 'codex',
  paused: false,
  avatar: 'mascot',
  avatarColor: '#3b82f6'
})

const BOT_HA = stampBotHost(
  'runtime:env-ha',
  makeTestBot({
    id: 'bot-ha',
    name: 'Home Ops',
    folderWorkspaceId: 'ws-ha',
    agent: 'claude',
    paused: false,
    avatar: 'mascot',
    avatarColor: '#10b981'
  })
)

const HOST_LABELS = new Map<ExecutionHostId, string>([
  [LOCAL_EXECUTION_HOST_ID, 'Mac Studio'],
  ['runtime:env-ha', 'orca-ha']
])

function seedItem(
  overrides: Partial<BotItem> & { uid: string; number: number; title: string }
): BotItem {
  return {
    description: 'Audit and deploy the updated configuration across connected hosts.',
    doneMeans: 'All checks pass and services respond cleanly.',
    status: 'working',
    version: 3,
    links: [],
    owner: { botId: BOT_STUDIO.id, name: BOT_STUDIO.name },
    chat: { id: 'chat-home', kind: 'home', title: 'Home Chat' },
    madeBy: null,
    people: [],
    question: null,
    closeNote: null,
    wait: null,
    lastEventId: 'e12',
    othersLastEventId: 'e12',
    snoozedUntil: null,
    lastActivityAt: NOW - 180_000,
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - 180_000,
    closedAt: null,
    ...overrides
  }
}

const ENTRIES: BotTaskEntry[] = dedupeAndSortBotTasks(
  [
    {
      key: `${BOT_STUDIO.hostId}\0u1`,
      botKey: `${BOT_STUDIO.hostId}\0${BOT_STUDIO.id}`,
      bot: BOT_STUDIO,
      hostLabel: 'Mac Studio',
      item: seedItem({
        uid: 'u1',
        number: 283,
        status: 'needs_you',
        title: 'Confirm cross-machine task move UX',
        description:
          'Should cross-host reassignment copy and cancel the source task with a confirmation?',
        doneMeans: 'Desktop, Web, and Mobile use the same handoff contract.',
        lastActivityAt: NOW - 120_000
      })
    },
    {
      key: `${BOT_HA.hostId}\0u2`,
      botKey: `${BOT_HA.hostId}\0${BOT_HA.id}`,
      bot: BOT_HA,
      hostLabel: 'orca-ha',
      item: seedItem({
        uid: 'u2',
        number: 41,
        status: 'working',
        title: 'Monitor Zigbee2MQTT bridge reconnects',
        owner: { botId: BOT_HA.id, name: BOT_HA.name },
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx_live_1',
            latest: null,
            title: 'Check USB serial logs',
            state: 'working',
            host: 'orca-ha',
            startedAt: NOW - 600_000,
            settledAt: null,
            report: null,
            pr: null
          }
        ],
        lastActivityAt: NOW - 300_000
      })
    },
    {
      key: `${BOT_STUDIO.hostId}\0u3`,
      botKey: `${BOT_STUDIO.hostId}\0${BOT_STUDIO.id}`,
      bot: BOT_STUDIO,
      hostLabel: 'Mac Studio',
      item: seedItem({
        uid: 'u3',
        number: 281,
        status: 'waiting',
        title: 'Wait for nightly CI build #9042',
        wait: { text: 'CI workflow completion', at: NOW + 1_800_000 },
        lastActivityAt: NOW - 1_200_000
      })
    },
    {
      key: `${BOT_HA.hostId}\0u4`,
      botKey: `${BOT_HA.hostId}\0${BOT_HA.id}`,
      bot: BOT_HA,
      hostLabel: 'orca-ha',
      item: seedItem({
        uid: 'u4',
        number: 39,
        status: 'planned',
        title: 'Rotate Tailscale auth key before expiry',
        owner: { botId: BOT_HA.id, name: BOT_HA.name },
        lastActivityAt: NOW - 7_200_000
      })
    }
  ],
  NOW
)

function BotTasksShowcase(): React.JSX.Element {
  const [filter, setFilter] = useState(INITIAL_BOT_TASKS_FILTER)
  const [selectedKey, setSelectedKey] = useState(ENTRIES[0]!.key)
  const counts = countBotTasksByStatus(ENTRIES, filter, NOW)
  const filtered = filterBotTasks(ENTRIES, filter, NOW)
  const grouped = groupBotTasks(filtered, NOW)
  const selected = ENTRIES.find((e) => e.key === selectedKey) ?? ENTRIES[0]!
  const machines: { hostId: ExecutionHostId; label: string; botCount: number; offline: boolean }[] =
    [
      { hostId: LOCAL_EXECUTION_HOST_ID, label: 'Mac Studio', botCount: 1, offline: false },
      { hostId: 'runtime:env-ha', label: 'orca-ha', botCount: 1, offline: false }
    ]
  return (
    <div className="flex h-[680px] w-[1120px] overflow-hidden rounded-lg border border-border bg-background">
      <div className="flex w-11 shrink-0 flex-col items-center border-r border-border/60 bg-sidebar py-3">
        <div className="relative flex size-8 items-center justify-center rounded-md bg-accent text-foreground">
          <List className="size-4" />
          <span className="absolute -top-1 -right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-status-warning px-1 text-[10px] font-semibold text-white">
            1
          </span>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <BotTasksHeader counts={counts} hasBots onNewTask={() => {}} onOpenTracker={() => {}} />
        <BotTasksFilterBar
          filter={filter}
          onFilterChange={setFilter}
          counts={counts}
          machines={machines}
          bots={[BOT_STUDIO, BOT_HA]}
          hostLabels={HOST_LABELS}
          searchRef={{ current: null }}
        />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="scrollbar-sleek w-[440px] shrink-0 overflow-y-auto border-r border-border/60">
            {(['needs_you', 'working', 'waiting', 'planned'] as const).map((sec) =>
              grouped[sec].length > 0 ? (
                <section key={sec}>
                  <div className="flex items-center justify-between border-b border-border/50 bg-muted/40 px-4 py-1.5 text-[11px] font-medium text-muted-foreground">
                    <span>
                      {sec === 'needs_you'
                        ? 'Needs you'
                        : sec === 'working'
                          ? 'In progress'
                          : sec === 'waiting'
                            ? 'Waiting'
                            : 'Planned'}
                    </span>
                    <span className="tabular-nums">{grouped[sec].length}</span>
                  </div>
                  {grouped[sec].map((entry) => (
                    <BotTasksListRow
                      key={entry.key}
                      entry={entry}
                      selected={entry.key === selected.key}
                      showHostBadge
                      now={NOW}
                      onSelect={(e) => setSelectedKey(e.key)}
                    />
                  ))}
                </section>
              ) : null
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col p-5">
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <div className="flex items-center gap-2">
                <BotAvatar bot={selected.bot} className="size-5 rounded text-2xs" />
                <span className="text-xs font-medium">{selected.bot.name}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {selected.hostLabel}
                </span>
              </div>
              <span className="rounded-md border border-border px-2.5 py-1 text-xs font-medium">
                Open bot chat
              </span>
            </div>
            <div className="mt-4 flex items-start justify-between gap-2">
              <h2 className="text-[15px] font-semibold">
                <span className="font-normal text-muted-foreground">#{selected.item.number}</span>{' '}
                {selected.item.title}
              </h2>
              <span className="rounded px-2 py-0.5 text-xs text-muted-foreground">Edit</span>
            </div>
            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <BotItemStatusIcon status={selected.item.status} />
              <span>Needs you · Home Chat · 2m ago</span>
            </div>
            <p className="mt-4 text-xs leading-relaxed text-foreground">
              {selected.item.description}
            </p>
            <div className="mt-4 rounded-md border border-border/60 bg-muted/30 p-3 text-xs">
              <div className="font-medium text-muted-foreground">Done means</div>
              <div className="mt-1 text-foreground">{selected.item.doneMeans}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export const listAndDetail = defineFixture({
  width: 1160,
  render: () => <BotTasksShowcase />
})

export const newTaskModal = defineFixture({
  width: 720,
  render: () => (
    <div className="h-[580px] w-[680px]">
      <BotTasksCreateDialog
        open
        onOpenChange={() => {}}
        bots={[BOT_STUDIO, BOT_HA]}
        hostLabels={HOST_LABELS}
        onCreated={() => {}}
      />
    </div>
  )
})

export const editAndTrackers = defineFixture({
  width: 720,
  render: () => (
    <div className="h-[540px] w-[680px]">
      <BotTasksHeader
        counts={{ open: 4, needs_you: 1, working: 1, waiting: 1, planned: 1, closed: 0 }}
        hasBots
        onNewTask={() => {}}
        onOpenTracker={() => {}}
      />
      <BotItemEditDialog open onOpenChange={() => {}} bot={BOT_STUDIO} item={ENTRIES[0]!.item} />
    </div>
  )
})
