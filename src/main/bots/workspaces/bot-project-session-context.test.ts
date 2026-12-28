import { describe, expect, it } from 'vitest'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { getBotMcpWorkspaceKey } from './bot-project-session-context'

const repo = (id: string): Repo => ({
  id,
  path: `/src/${id}`,
  displayName: id,
  badgeColor: '#737373',
  addedAt: 1
})

const project = (id: string, repoId?: string): Project => ({
  id,
  displayName: id,
  badgeColor: '#737373',
  sourceRepoIds: repoId ? [repoId] : [],
  members: repoId ? [{ id: `m-${repoId}`, displayName: repoId, kind: 'git', repoId }] : [],
  createdAt: 1,
  updatedAt: 1
})

describe('getBotMcpWorkspaceKey', () => {
  it('keeps the bot-home fallback when only a later bound Project has a local repo', () => {
    const repos = new Map([['repo-b', repo('repo-b')]])
    const store = {
      getRepo: (id: string) => repos.get(id),
      getProjects: () => [project('proj-a'), project('proj-b', 'repo-b')],
      getProjectHostSetups: () => []
    }
    const bot = makeTestBot({
      folderWorkspaceId: 'home',
      projectId: 'proj-a',
      projectIds: ['proj-a', 'proj-b']
    })
    expect(getBotMcpWorkspaceKey(bot, store)).toBe(folderWorkspaceKey('home'))
  })

  it('uses the first bound Project local repo', () => {
    const repos = new Map([
      ['repo-a', repo('repo-a')],
      ['repo-b', repo('repo-b')]
    ])
    const store = {
      getRepo: (id: string) => repos.get(id),
      getProjects: () => [project('proj-a', 'repo-a'), project('proj-b', 'repo-b')],
      getProjectHostSetups: () => []
    }
    const bot = makeTestBot({
      folderWorkspaceId: 'home',
      projectId: 'proj-a',
      projectIds: ['proj-a', 'proj-b']
    })
    expect(getBotMcpWorkspaceKey(bot, store)).toBe('repo-a')
  })
})
