import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { BotController } from '../core/bot-controller'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { botStructuredSessionWiring } from '../chats/bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from '../turns/bot-turn-rows'

/** A real BotController and session wiring over one saved bot; the caller removes `tempDirs`. */
export async function createBotHarness(
  initial: Bot,
  tempDirs: string[],
  groupMemberBotId?: (sessionId: string) => string | undefined
) {
  const botsRoot = await mkdtemp(join(tmpdir(), 'orca-bot-follow-'))
  tempDirs.push(botsRoot)
  let savedBot: Bot = { ...initial, folder: initial.id }
  await writeBotHome(localBotHomeFilesystem, join(botsRoot, savedBot.id), savedBot)
  const agentChangedCalls: Bot[] = []
  let flushCount = 0
  let flushed = Promise.resolve()
  const rootCalls: string[] = []
  const store = {
    getBots: () => [savedBot],
    saveBot: (next: Bot) => {
      savedBot = next
    },
    removeBot: () => {},
    getProjectGroups: () => [],
    createProjectGroup: () => ({ id: 'pg', name: 'Bots', hidden: true, createdAt: 0 }),
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => {},
    getRepos: () => [],
    getSettings: () => ({}),
    flushPendingOrThrowAsync: async () => {
      flushCount += 1
      await flushed
    }
  }
  const bots = new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RuntimeStore subset for BotController tests.
    getStore: () => store as never,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async () => {
      throw new Error('unused')
    },
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    botAgentChanged: (next) => agentChangedCalls.push(next),
    botsRoot: () => botsRoot,
    slackIconsRoot: () => join(botsRoot, 'icons'),
    shareRolesFile: () => join(botsRoot, 'bot-share-roles.json'),
    filesystem: localBotHomeFilesystem
  })
  const rootBySession = new Map<string, string>()
  const wiring = botStructuredSessionWiring({
    store: () => store,
    bots,
    chats: NO_BOT_CHAT_JOURNAL,
    work: {
      turnNote: async () => null,
      handedOver: () => {},
      turnEnded: () => {}
    },
    lookAround: {
      botOfLook: () => null,
      botOfReplyOnly: () => null,
      lookTurnIsQuiet: () => false
    },
    turnReplied: () => {},
    groupMemberBotId,
    rootOfSession: (id) => {
      rootCalls.push(id)
      return rootBySession.get(id) ?? id
    }
  })
  return {
    botsRoot,
    bots,
    wiring,
    rootBySession,
    rootCalls,
    flushes: () => flushCount,
    holdFlushes: (until: Promise<void>) => {
      flushed = until
    },
    agentChangedCalls,
    bot: () => savedBot
  }
}

export function botLocation(folderWorkspaceId: string) {
  return {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(folderWorkspaceId),
    workspaceKind: 'folder' as const
  }
}
