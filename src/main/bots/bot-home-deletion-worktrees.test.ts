import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem } from './bot-home'
import { refuseBotHomeWorktrees } from './bot-home-deletion-worktrees'
import { deleteBotHandler } from '../runtime/rpc/methods/bots-delete-cleanup'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixtures supply the store fields used by bot deletion.
const stub = <T>(value: unknown): T => value as T
const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

it('refuses deleting a home containing a registered worktree before changing bot state or files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-bot-delete-worktree-'))
  roots.push(root)
  const home = join(root, 'fixture')
  const checkout = join(home, 'workspaces', 'feature')
  const repo = join(root, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '--quiet', repo])
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'fixture'
  ])
  execFileSync('git', ['-C', repo, 'worktree', 'add', '--quiet', '-b', 'fixture', checkout])
  const work = join(checkout, 'uncommitted.txt')
  writeFileSync(work, 'irreplaceable work\n')
  writeFileSync(join(home, 'bot.json'), JSON.stringify({ id: 'fixture-bot' }))
  const bot = stub<Bot>({ id: 'fixture-bot', folder: 'fixture', folderWorkspaceId: 'fixture-home' })
  const bots = [bot]
  const effects: string[] = []
  const store = stub<RuntimeStore>({
    getBots: () => bots,
    saveBot: () => {},
    removeBot: () => {
      bots.splice(0)
      effects.push('record')
    },
    getProjectGroups: () => [],
    createProjectGroup: () => {},
    getFolderWorkspaces: () => [{ id: bot.folderWorkspaceId, folderPath: home }],
    updateFolderWorkspace: () => {},
    getAllWorktreeMeta: () => ({
      [`repo::${checkout}`]: { hostId: 'local', instanceId: 'fixture-worktree' }
    })
  })
  const controller = new BotController({
    getStore: () => store,
    botsRoot: () => root,
    slackIconsRoot: () => join(root, 'icons'),
    filesystem: localBotHomeFilesystem,
    createFolderWorkspace: async () => {
      throw new Error('not used')
    },
    deleteFolderWorkspace: async () => {
      effects.push('workspace')
    },
    deleteBotAutomations: async () => {
      effects.push('automations')
    },
    leaveBotGroups: async () => {
      effects.push('groups')
    },
    notifyBotsWritten: () => {
      effects.push('notify')
    }
  })
  const result = await controller
    .delete({ botId: bot.id, deleteFolder: true })
    .catch((error: Error) => error)
  expect(existsSync(work), 'registered checkout must survive bot home deletion').toBe(true)
  expect(readFileSync(work, 'utf8')).toBe('irreplaceable work\n')
  expect(result).toBeInstanceOf(Error)
  expect(String(result)).toContain('registered worktree')
  expect(bots).toEqual([bot])
  expect(effects).toEqual([])
  await expect(
    deleteBotHandler(
      { botId: bot.id, deleteFolder: true },
      stub<OrcaRuntimeService>({
        bots: controller,
        requireStore: () => {
          throw new Error('RPC cleanup must not start')
        }
      })
    )
  ).rejects.toThrow('registered worktree')
  await controller.delete({ botId: bot.id })
  expect(readFileSync(work, 'utf8')).toBe('irreplaceable work\n')
  expect(bots).toEqual([])
})

it('checks local Windows and folder-project paths without confusing sibling paths or remote hosts', () => {
  const home = 'C:\\Bots\\Fixture'
  const nested =
    'repo::c:/bots/fixture/workspaces/task::workspace:11111111-1111-1111-1111-111111111111'
  const store = {
    getAllWorktreeMeta: () => ({
      [nested]: stub<WorktreeMeta>({ hostId: 'ssh:other' }),
      'repo::C:/Bots/Fixture-other/task': stub<WorktreeMeta>({ hostId: 'local' })
    })
  }
  expect(() => refuseBotHomeWorktrees(store, home)).not.toThrow()
  const local = {
    ...store,
    getAllWorktreeMetaForHost: () => ({ [nested]: stub<WorktreeMeta>({ hostId: 'local' }) })
  }
  expect(() => refuseBotHomeWorktrees(local, home)).toThrow('registered worktree')
})
