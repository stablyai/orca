import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { initDataPath } from '../../persistence/loading-store/user-data-path'
import { botHomeFolder } from '../workspaces/bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from '../turns/bot-turn-rows'
import type { BotController } from '../core/bot-controller'
import { makeTestBot } from '../core/bot.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

it("loads a worker's starting bot skills from bot home outside that workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-bot-worker-skills-'))
  tempDirs.push(root)
  const userData = join(root, 'user-data')
  const environment: AppEnvironment = {
    getPath: (name) => (name === 'userData' ? userData : join(root, name)),
    getAppPath: () => root,
    getVersion: () => 'test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(environment)
  initDataPath()

  const bot = makeTestBot({ id: 'bot-1', folder: 'bot-1', folderWorkspaceId: 'home-1' })
  const otherBot = makeTestBot({ id: 'bot-2', folder: 'bot-2', folderWorkspaceId: 'home-2' })
  const home = botHomeFolder(bot)
  const skillFolder = join(home, 'skills', 'review')
  const otherSkillFolder = join(botHomeFolder(otherBot), 'skills', 'other')
  await mkdir(skillFolder, { recursive: true })
  await mkdir(otherSkillFolder, { recursive: true })
  await writeFile(
    join(skillFolder, 'SKILL.md'),
    '---\nname: review\ndescription: Review code changes\n---\n'
  )
  await writeFile(
    join(otherSkillFolder, 'SKILL.md'),
    '---\nname: other\ndescription: Other bot skill\n---\n'
  )

  const wiring = botStructuredSessionWiring({
    store: () => ({ getBots: () => [bot, otherBot], getRepos: () => [], getSettings: () => ({}) }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the skill-only test never calls BotController callbacks.
    bots: {
      endFirstRun: async () => {},
      memory: async () => null,
      setHome: async () => bot,
      homeCleared: async () => {}
    } as unknown as Pick<
      BotController,
      'endFirstRun' | 'memory' | 'soul' | 'setHome' | 'homeCleared'
    >,
    chats: NO_BOT_CHAT_JOURNAL,
    work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
    turnReplied: () => {},
    workerBotId: (sessionId) =>
      sessionId === 'worker-1' || sessionId === 'worker-in-other' ? bot.id : null
  })
  const expected = [await realpath(skillFolder)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the callback reads only sessionId and workspace identity.
  const record = {
    sessionId: 'worker-1',
    location: { workspaceId: folderWorkspaceKey('worker-workspace') }
  } as AgentSessionRecord
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the callback reads only sessionId and workspace identity.
  const workerInOtherHome = {
    sessionId: 'worker-in-other',
    location: { workspaceId: folderWorkspaceKey(otherBot.folderWorkspaceId) }
  } as AgentSessionRecord

  await expect(wiring.resolveSessionOwnSkills(record)).resolves.toEqual(expected)
  await expect(wiring.resolveSessionOwnSkills(workerInOtherHome)).resolves.toEqual(expected)
})
