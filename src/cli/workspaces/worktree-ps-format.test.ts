import { expect, it } from 'vitest'
import type { BotRosterEntry } from '../../shared/bot-roster'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { formatWorktreePs, oneLine } from './worktree-ps-format'

it('does not split an emoji at the 240-code-unit cut', () => {
  const a238 = 'a'.repeat(238)
  expect(oneLine(`${a238}😀tail`)).toBe(`${a238}…`)
})

it('prints other bots the same whether or not their chats were read', () => {
  const row = {
    worktreeId: 'repo::/w',
    repoId: 'repo',
    repo: 'repo',
    path: '/w',
    branch: 'fix/thing',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'w',
    workspaceStatus: 'in-progress',
    sortOrder: 0,
    lastActivityAt: 1_000,
    linkedIssue: null,
    linkedPR: null,
    agents: [],
    unread: false
  } as unknown as RuntimeWorktreePsSummary
  const bot: BotRosterEntry = {
    id: 'b',
    name: 'Triage',
    agent: 'claude',
    paused: false,
    specialty: 'Sorts issues',
    linked: []
  }
  const listing = { worktrees: [row], totalCount: 1, truncated: false }
  // Text mode asks the roster without chats, so its output must not depend on them.
  expect(formatWorktreePs(listing, 2_000, [{ ...bot, chats: { count: 3, home: true } }])).toBe(
    formatWorktreePs(listing, 2_000, [bot])
  )
})
