import { describe, expect, it } from 'vitest'
import { BOT_MAX_SKILL_PROJECTS } from '../../../../../shared/bot-types'
import {
  canToggleBotSkillProject,
  chunkBotSkillProjectIds,
  nextLinkedSkillProjects
} from '../../../../../shared/bots/bot-skill-projects'
import { BotSkillProjectsScan } from '../../../../../shared/rpc-contract/bots-lifecycle-params'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  filterBotSkillPickerItems,
  reposOnBotHost,
  unlistedLinkedSkillProjectIds
} from './use-bot-skill-projects'

function makeRepo(id: string, displayName: string, extra: Partial<Repo> = {}): Repo {
  return {
    id,
    path: `/srv/repos/${displayName}`,
    displayName,
    badgeColor: '#737373',
    addedAt: 1,
    ...extra
  }
}

describe('bot skill project host scoping and toggle invariants', () => {
  it('scopes repos to the bot host across local, desktop SSH, paired runtime, nested SSH, and WSL hosts', () => {
    const all: Repo[] = [
      makeRepo('mac-1', 'my-repo'),
      makeRepo('ssh-1', 'gpu-repo', { connectionId: 'gpu-box' }),
      makeRepo('linux-1', 'my-repo', { executionHostId: 'runtime:linux-srv' }),
      makeRepo('linux-ssh', 'remote-ssh', {
        executionHostId: 'runtime:linux-srv',
        connectionId: 'inner-ssh'
      }),
      makeRepo('wsl-1', 'wsl-repo', { executionHostId: 'runtime:wsl%3AUbuntu' }),
      makeRepo('other-1', 'other-repo', { executionHostId: 'runtime:other-srv' })
    ]

    expect(reposOnBotHost(all, 'local').map((repo) => repo.id)).toEqual(['mac-1', 'ssh-1'])
    expect(reposOnBotHost(all, 'runtime:linux-srv').map((repo) => repo.id)).toEqual([
      'linux-1',
      'linux-ssh'
    ])
    expect(reposOnBotHost(all, 'runtime:wsl:Ubuntu').map((repo) => repo.id)).toEqual(['wsl-1'])
  })

  it('keeps unlisted linked IDs removable in picker items while excluding unlinked foreign repos', () => {
    const hostRepos = reposOnBotHost(
      [
        makeRepo('mac-foreign', 'mac-project'),
        makeRepo('linux-ok', 'linux-project', { executionHostId: 'runtime:linux-srv' })
      ],
      'runtime:linux-srv'
    )
    const unlisted = unlistedLinkedSkillProjectIds(hostRepos, ['mac-foreign', 'mac-foreign'])
    expect(unlisted).toEqual(['mac-foreign'])

    const items = filterBotSkillPickerItems(hostRepos, unlisted, '', null, null)
    expect(items).toEqual([
      { id: 'linux-ok', displayName: 'linux-project' },
      { id: 'mac-foreign', displayName: 'mac-foreign' }
    ])
  })

  it('only allows adding scan-confirmed local projects while always allowing unlinking existing ones', () => {
    // Unconfirmed (scan pending), missing, and remote projects cannot be added.
    expect(canToggleBotSkillProject(false, undefined)).toBe(false)
    expect(canToggleBotSkillProject(false, 'missing')).toBe(false)
    expect(canToggleBotSkillProject(false, 'remote')).toBe(false)
    expect(nextLinkedSkillProjects([], 'deleted-id', undefined, BOT_MAX_SKILL_PROJECTS)).toBeNull()
    expect(nextLinkedSkillProjects([], 'deleted-id', 'missing', BOT_MAX_SKILL_PROJECTS)).toBeNull()
    expect(nextLinkedSkillProjects([], 'ssh-id', 'remote', BOT_MAX_SKILL_PROJECTS)).toBeNull()

    // Existing wrong/unconfirmed links can be unlinked, and a repeat toggle before save settles cannot re-add them.
    for (const status of [undefined, 'missing', 'remote'] as const) {
      expect(canToggleBotSkillProject(true, status)).toBe(true)
      const afterUnlink = nextLinkedSkillProjects(
        ['orphan'],
        'orphan',
        status,
        BOT_MAX_SKILL_PROJECTS
      )
      expect(afterUnlink).toEqual([])
      expect(
        nextLinkedSkillProjects(afterUnlink!, 'orphan', status, BOT_MAX_SKILL_PROJECTS)
      ).toBeNull()
    }

    // Confirmed local projects can be linked and unlinked.
    expect(canToggleBotSkillProject(false, 'local')).toBe(true)
    expect(nextLinkedSkillProjects([], 'linux-ok', 'local', BOT_MAX_SKILL_PROJECTS)).toEqual([
      'linux-ok'
    ])
    expect(
      nextLinkedSkillProjects(['linux-ok'], 'linux-ok', 'local', BOT_MAX_SKILL_PROJECTS)
    ).toEqual([])
  })

  it('batches scans above 500 IDs so every RPC payload satisfies BotSkillProjectsScan', () => {
    const ids = Array.from({ length: 501 }, (_, index) => `repo-${index}`)
    const batches = chunkBotSkillProjectIds(ids)

    expect(batches.map((batch) => batch.length)).toEqual([500, 1])
    expect(batches.flat()).toEqual(ids)
    for (const batch of batches) {
      expect(() => BotSkillProjectsScan.parse({ repoIds: batch })).not.toThrow()
    }
  })
})
