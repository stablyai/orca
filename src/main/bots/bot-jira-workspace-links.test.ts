import { expect, it } from 'vitest'
import { idleHomeRow, type BotChatHostChat } from '../../shared/bots/bot-chat-tree-homes'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../shared/worktree/metadata/meta-persisted-defaults'
import { keptJiraWorkspaceLinks } from '../../shared/bots/bot-jira-workspace-roots'
import { botsAffectedByJiraWrite } from './bot-jira-project-changes'
import { linkJiraWorkspaces } from './bot-jira-workspace-links'

function chat(chatId: string, issue: string): BotChatHostChat {
  return {
    ...idleHomeRow(chatId),
    origin: 'side',
    title: `${issue}: Review patch`,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

function root(instanceId: string, ...urls: string[]): RuntimeWorktreeRecord {
  const git = {
    path: `/work/${instanceId}`,
    head: 'abc',
    branch: 'topic',
    isBare: false,
    isMainWorktree: false
  }
  return {
    ...git,
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    git,
    id: `demo::${git.path}`,
    instanceId,
    hostId: 'local',
    repoId: 'demo',
    displayName: instanceId,
    comment: '',
    isUnread: false,
    sortOrder: 0,
    lastActivityAt: 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    linkedItems: urls.map((url) => ({
      provider: 'jira',
      type: 'issue',
      number: 0,
      identifier: url.split('/').at(-1),
      url
    }))
  }
}

const site = { origin: 'https://jira.example', sitePath: '/team' }
const issue = (n: number) => `https://jira.example/team/browse/DEMO-${n}`

it('matches only open ticket chats and roots from the configured Jira site', () => {
  const chats = [
    { ...chat('teammate-home', 'DEMO-1'), whoseHome: { accountId: 'alex' } },
    { ...chat('closed', 'DEMO-1'), closed: true },
    chat('bot-group-member-sample', 'DEMO-1'),
    chat('ticket', 'DEMO-1')
  ]
  const roots = [
    root('other-site', 'https://jira.example/other/browse/DEMO-1'),
    root('project-root', issue(1))
  ]
  expect(linkJiraWorkspaces(chats, roots, site)).toEqual([
    { chatId: 'ticket', instanceId: 'project-root' }
  ])
})

it('omits ambiguous associations while keeping the unambiguous issue in the same project', () => {
  const chats = [
    chat('a', 'DEMO-1'),
    chat('b', 'DEMO-1'),
    chat('c', 'DEMO-2'),
    chat('d', 'DEMO-3'),
    chat('e', 'DEMO-4')
  ]
  const roots = [
    root('one', issue(1)),
    root('two', issue(2)),
    root('also-two', issue(2)),
    root('multi', issue(3), issue(5)),
    root('four', issue(4))
  ]
  expect(linkJiraWorkspaces(chats, roots, site)).toEqual([{ chatId: 'e', instanceId: 'four' }])
})

it('keeps only previously accepted links that still match one project root when folded', () => {
  const ticket = chat('ticket', 'DEMO-1')
  const accepted = { chatId: 'ticket', instanceId: 'root' }
  const tree = {
    chats: [ticket],
    workspaceChats: {},
    workspaceLinks: [accepted],
    workspaceLinkScope: { repoId: 'demo', ...site }
  }
  const project = root('root', issue(1))
  const otherProject = { ...root('other-root', issue(1)), repoId: 'other' }
  expect(keptJiraWorkspaceLinks(tree, [project, otherProject])).toEqual([accepted])
  expect(keptJiraWorkspaceLinks(tree, [project, root('also-one', issue(1))])).toEqual([])
  expect(keptJiraWorkspaceLinks(tree, [root('root', issue(2)), otherProject])).toEqual([])
  expect(keptJiraWorkspaceLinks(tree, [{ ...project, isArchived: true }])).toEqual([])
})

it('invalidates opted-in bots on local Jira attachment additions and removals', () => {
  const projects = new Map([
    ['bot-a', 'demo'],
    ['bot-b', 'other']
  ])
  const empty = root('workspace')
  const linked = root('workspace', issue(1))
  const write = { worktreeId: linked.id, hostId: 'local' as const, previous: empty, next: linked }
  expect(botsAffectedByJiraWrite(projects, write)).toEqual(['bot-a'])
  expect(botsAffectedByJiraWrite(projects, { ...write, previous: linked, next: empty })).toEqual([
    'bot-a'
  ])
  expect(
    botsAffectedByJiraWrite(projects, {
      ...write,
      previous: linked,
      next: { ...linked, isUnread: true }
    })
  ).toEqual([])
  expect(botsAffectedByJiraWrite(projects, { ...write, hostId: 'ssh:remote' })).toEqual([])
})
