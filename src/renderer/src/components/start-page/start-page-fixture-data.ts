import type { Repo } from '#shared/repository/repo-types'
import { mascotAvatar, type BotMascotId } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { StartPageContact } from '@/lib/workspace/creation/start-page-contact-pick'

export const REPO: Repo = {
  id: 'fixture-shop',
  path: '/src/shop',
  displayName: 'shop',
  badgeColor: '#7c3aed',
  addedAt: 0
}

const botNamed = (id: string, name: string, mascot: BotMascotId, paused = false): Bot => ({
  id,
  name,
  hostId: 'local',
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  agent: 'claude',
  avatar: mascotAvatar(mascot),
  paused,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: `chat-${id}`,
  createdAt: 1,
  updatedAt: 1
})
const BOTS = [
  botNamed('triage', 'Triage bot', 'K2'),
  botNamed('release', 'Release manager', 'H1'),
  botNamed('disk', 'Disk Space', 'D1', true)
]

const contactOf = (bot: Bot): StartPageContact => ({
  kind: 'bot',
  key: `bot:${bot.id}`,
  hostId: bot.hostId,
  id: bot.id,
  name: bot.name,
  ready: !bot.paused,
  paused: bot.paused,
  members: [bot],
  source: { bot }
})
const SHIP_ROOM: BotGroup = {
  id: 'ship-room',
  hostId: 'local',
  name: 'Ship room',
  folder: 'ship-room',
  folderWorkspaceId: 'fw-ship-room',
  members: [],
  replyMode: { kind: 'all' },
  revision: 1,
  createdAt: 1
}
export const CONTACTS: readonly StartPageContact[] = [
  ...BOTS.map(contactOf),
  {
    kind: 'group',
    key: 'group:ship-room',
    hostId: 'local',
    id: SHIP_ROOM.id,
    name: SHIP_ROOM.name,
    ready: true,
    paused: false,
    members: BOTS,
    source: { group: SHIP_ROOM }
  },
  ...['Docs writer', 'Standup notes', 'Design review', 'On-call helper'].map((name, index) =>
    contactOf({ ...BOTS[index % 3], id: name, name, paused: false })
  )
]

const item = (
  type: GitHubWorkItem['type'],
  number: number,
  title: string,
  state: GitHubWorkItem['state'],
  minutesAgo: number
): GitHubWorkItem => ({
  id: `${type}-${number}`,
  repoId: 'fixture-shop',
  type,
  number,
  title,
  state,
  url: `https://github.com/acme/shop/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
  labels: [],
  updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  author: null
})
export const ITEMS = [
  item('pr', 1212, 'fix(checkout): retry failed card payments', 'open', 4),
  item('issue', 1188, '[Bug][Payments] Payments fail on flaky networks', 'open', 50),
  item('pr', 1207, 'Show the cart total while shipping loads', 'draft', 60 * 3),
  item('pr', 1201, 'feat(address): move checkout to the new address form', 'merged', 60 * 26),
  item(
    'issue',
    974,
    'Discount codes ignore the currency of the cart they are applied to when a gift card covers part of it',
    'closed',
    60 * 24 * 9
  ),
  item('pr', 968, 'chore: update the payment SDK', 'merged', 60 * 24 * 12),
  item('issue', 951, 'Receipts show the wrong time zone', 'open', 60 * 24 * 15),
  item('issue', 940, 'Cart badge keeps its count after checkout', 'open', 60 * 24 * 21)
]

export const SHOT = btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#7c3aed"/></svg>'
)
