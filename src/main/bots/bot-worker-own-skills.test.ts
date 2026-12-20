import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { setAppEnvironment, type AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { initDataPath } from '../persistence/loading-store/user-data-path'
import { botHomeFolder } from './bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import type { BotController } from './bot-controller'
import { makeTestBot } from './bot.test-fixture'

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

  const bot = makeTestBot({ folder: 'bot-1' })
  const home = botHomeFolder(bot)
  const skillFolder = join(home, 'skills', 'review')
  await mkdir(skillFolder, { recursive: true })
  await writeFile(
    join(skillFolder, 'SKILL.md'),
    '---\nname: review\ndescription: Review code changes\n---\n'
  )

  const wiring = botStructuredSessionWiring({
    store: () => ({ getBots: () => [bot], getRepos: () => [], getSettings: () => ({}) }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the skill-only test never calls BotController callbacks.
    bots: {
      endFirstRun: async () => {},
      memory: async () => null,
      setHome: async () => bot
    } as unknown as Pick<BotController, 'endFirstRun' | 'memory' | 'setHome'>,
    chats: NO_BOT_CHAT_JOURNAL,
    work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
    turnReplied: () => {},
    workerBotId: (sessionId) => (sessionId === 'worker-1' ? bot.id : null)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the callback reads only sessionId and workspace identity.
  const record = {
    sessionId: 'worker-1',
    location: { workspaceId: folderWorkspaceKey('worker-workspace') }
  } as AgentSessionRecord

  await expect(wiring.resolveSessionOwnSkills(record)).resolves.toEqual([
    await realpath(skillFolder)
  ])
})
