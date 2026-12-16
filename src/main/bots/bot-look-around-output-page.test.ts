import { expect, it } from 'vitest'
import { formatBotItemShow } from '../../cli/bots/bot-items-format'
import { formatWorktreePs } from '../../cli/workspaces/worktree-ps-format'
import type { BotItem } from '../../shared/bots/bot-items'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { lookAroundOutputPage } from './bot-look-around-output-page'

const item: BotItem = {
  uid: 'fixture-item',
  number: 1,
  owner: { botId: 'fixture-bot', name: 'Fixture' },
  title: 'Synthetic item',
  description: null,
  doneMeans: null,
  status: 'working',
  chat: { id: 'fixture-chat', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 2,
  lastEventId: 'e2',
  othersLastEventId: 'e2',
  snoozedUntil: null,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  closedAt: null
}

const workspace: RuntimeWorktreePsSummary = {
  worktreeId: 'fixture::first',
  repoId: 'fixture',
  repo: 'fixture',
  path: '/fixture/first',
  branch: 'first',
  isArchived: false,
  isMainWorktree: false,
  hasHostSidebarActivity: false,
  parentWorktreeId: null,
  childWorktreeIds: [],
  displayName: 'First workspace',
  workspaceStatus: 'in-progress',
  sortOrder: 0,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  comment: '',
  isPinned: false,
  isActive: false,
  unread: false,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  lastOutputAt: null,
  preview: '🧪'.repeat(4000),
  status: 'inactive',
  agents: []
}

const itemOutput = formatBotItemShow(
  {
    item,
    events: ['🧪'.repeat(4000), 'ITEM_TAIL_MARKER'].map((text, index) => ({
      id: `e${index + 1}`,
      kind: 'commented',
      actor: { kind: 'bot', botId: 'fixture-bot', chatId: 'fixture-chat' },
      data: { text },
      at: 1
    }))
  },
  1
)
const workspaceOutput = formatWorktreePs(
  {
    worktrees: [
      workspace,
      {
        ...workspace,
        worktreeId: 'fixture::last',
        displayName: 'WORKSPACE_TAIL_MARKER',
        preview: ''
      }
    ],
    totalCount: 2,
    truncated: false
  },
  1
)

it.each([
  ['item detail', itemOutput, 'ITEM_TAIL_MARKER'],
  ['workspace listing', workspaceOutput, 'WORKSPACE_TAIL_MARKER']
])('round-trips oversized %s output to its tail in bounded UTF-8 pages', (_, text, tail) => {
  const output = Buffer.from(text)
  expect(output.length).toBeGreaterThan(4096)
  expect(output.subarray(0, 4096).toString()).not.toContain(tail)
  const pages: string[] = []
  let offset: number | undefined = 0
  while (offset !== undefined) {
    const page = lookAroundOutputPage(output, offset)!
    expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(3072)
    if (page.nextOffset !== undefined) {
      expect(page.nextOffset).toBeGreaterThan(offset)
    }
    pages.push(page.text)
    offset = page.nextOffset
  }
  expect(pages.join('')).toBe(text)
  expect(pages.at(-1)).toContain(tail)
})

it('does not emit an empty continuation at an exact boundary or accept invalid byte offsets', () => {
  const output = Buffer.from(`${'a'.repeat(3068)}🧪`)
  expect(lookAroundOutputPage(output, 0)).toEqual({ text: output.toString() })
  for (const offset of [-1, 0.5, 3070, 3072, 3073]) {
    expect(lookAroundOutputPage(output, offset)).toBeNull()
  }
})
