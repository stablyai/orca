import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { CODEX_STRUCTURED_AGENT } from '../codex/structured/launch/codex-structured-agent-definition'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { PI_RPC_AGENT } from '../pi/rpc-agent-definition'
import { structuredAgentsDeclaringNothing } from '../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { localBotHomeFilesystem } from './bot-home'
import { createBotLaunchInstructionsTracker } from './bot-launch-instructions-tracker'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from './bot-turn-context'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'

export function makeSyntheticBot(id: string, agent: 'codex' | 'claude' = 'codex'): Bot {
  return BotSchema.parse({
    id,
    hostId: 'local',
    name: 'Scout',
    agent: agent === 'codex' ? 'pi' : 'claude',
    folder: 'scout',
    folderWorkspaceId: `bot-${id}`,
    avatar: '',
    paused: false,
    notifications: {
      needsPermission: false,
      taskComplete: false,
      couldNotFinish: false
    },
    members: [],
    slack: {
      appId: 'A1',
      teamId: 'T1'
    },
    createdAt: 1000,
    updatedAt: 1000
  })
}

export function createBotWiring(
  bot: Bot,
  homeDir: string,
  setBotHomeDir: (dir: string) => void,
  homeFs?: Parameters<typeof botStructuredSessionWiring>[0]['homeFs']
) {
  setBotHomeDir(homeDir)
  return botStructuredSessionWiring({
    store: () => ({
      getBots: () => [bot],
      getRepos: () => []
    }),
    bots: {
      endFirstRun: async () => {},
      memory: createBotMemoryRecord({
        readText: async () => null,
        replaceText: async () => false,
        writeText: async () => true
      }),
      setHome: async () => bot
    },
    chats: NO_BOT_CHAT_JOURNAL,
    work: {
      turnNote: async () => null,
      handedOver: () => {},
      turnEnded: () => {}
    },
    lookAround: {
      botOfLook: () => null,
      botOfTidyUp: () => null,
      lookTurnIsQuiet: () => false
    },
    turnReplied: () => {},
    ...(homeFs ? { homeFs } : {})
  })
}

export async function createBotRefreshRig(
  helpers: {
    trackTempDir: (dir: string) => void
    setBotHomeDir: (dir: string) => void
    setRig: (rig: QueuedMessageTestRig) => void
  },
  options: {
    agent: 'pi' | 'claude'
    soul: string
    hasOpenDispatch?: (
      record: Pick<AgentSessionRecord, 'sessionId' | 'location' | 'conversationCommand'>
    ) => boolean
    homeFs?: Parameters<typeof botStructuredSessionWiring>[0]['homeFs']
    keptLaunchOutgrown?: (
      sessionId: string,
      outdated: boolean,
      owes: () => Promise<boolean>
    ) => boolean | 'pending' | undefined | Promise<boolean | 'pending' | undefined>
    wrapLaunchInstructionsChanged?: (
      defaultChanged: (sessionId: string) => Promise<boolean>
    ) => (sessionId: string) => Promise<boolean>
  }
) {
  const homeDir = await mkdtemp(join(tmpdir(), 'orca-soul-refresh-'))
  helpers.trackTempDir(homeDir)
  await writeFile(join(homeDir, 'SOUL.md'), options.soul, 'utf8')

  const rigAgent = options.agent === 'pi' ? 'codex' : 'claude'
  const bot = makeSyntheticBot('b-synth', rigAgent)
  const wiring = createBotWiring(bot, homeDir, helpers.setBotHomeDir, options.homeFs)
  const launchedPrompts: string[] = []
  const warnLogs: { message: string; context?: Record<string, unknown> }[] = []
  const logger = {
    ...createStructuredAgentSessionLogger(),
    warn: (message: string, context?: Record<string, unknown>) => {
      warnLogs.push({ message, context })
    }
  }

  let startCount = 0
  const rig = await createQueuedMessageTestRig({
    ...(rigAgent === 'claude' ? { agent: 'claude' as const } : {}),
    restartable: true,
    location: {
      executionHostId: 'local',
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      workspaceKind: 'folder',
      wslDistro: null
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (acquireInput) => {
        const isResume = startCount > 0
        startCount += 1
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the record fields read by resolveSessionInstructions.
        const record = {
          sessionId: acquireInput.identity.sessionId,
          provider: rigAgent,
          location: {
            executionHostId: 'local',
            workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
            workspaceKind: 'folder',
            wslDistro: null
          },
          providerHandleChain: isResume ? [{}] : []
        } as unknown as Parameters<typeof wiring.resolveSessionInstructions>[0]
        const prompt = await wiring.resolveSessionInstructions(
          record,
          homeDir,
          null,
          options.agent === 'pi'
        )
        if (prompt) {
          launchedPrompts.push(prompt)
        }
        return scripted.acquire(acquireInput)
      },
      ...(options.keptLaunchOutgrown ? { keptLaunchOutgrown: options.keptLaunchOutgrown } : {})
    }),
    hostDeps: {
      agents: structuredAgentsDeclaringNothing([
        { ...CODEX_STRUCTURED_AGENT, instructionsEachStart: true },
        CLAUDE_STRUCTURED_AGENT
      ]),
      logger,
      turnContext: wiring.turnContext,
      launchInstructionsChanged: options.wrapLaunchInstructionsChanged
        ? options.wrapLaunchInstructionsChanged(wiring.launchInstructionsChanged)
        : wiring.launchInstructionsChanged,
      ...(options.hasOpenDispatch ? { hasOpenDispatch: options.hasOpenDispatch } : {})
    }
  })
  helpers.setRig(rig)

  const dispatchTexts = (): string[] =>
    rig.dispatch.mock.calls.map((call) =>
      call[0].body.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
    )

  return {
    rig,
    homeDir,
    bot,
    wiring,
    launchedPrompts,
    warnLogs,
    startCount: () => startCount,
    dispatchTexts
  }
}

export async function setupBotTrackerFixture(
  helpers: { trackTempDir: (dir: string) => void; setBotHomeDir: (dir: string) => void },
  agent: 'codex' | 'claude',
  soul: string,
  memory: string
) {
  const homeDir = await mkdtemp(join(tmpdir(), 'orca-soul-tracker-'))
  helpers.trackTempDir(homeDir)
  await writeFile(join(homeDir, 'SOUL.md'), soul, 'utf8')
  await writeFile(join(homeDir, 'MEMORY.md'), memory, 'utf8')
  const bot = makeSyntheticBot(`b-${agent}`, agent)
  helpers.setBotHomeDir(homeDir)
  const makeTracker = () => {
    const turnContext = createBotTurnContext(localBotHomeFilesystem)
    const tracker = createBotLaunchInstructionsTracker(
      () => bot,
      (botId) => (botId === bot.id ? bot : undefined),
      () => ({}),
      turnContext
    )
    return { turnContext, tracker }
  }
  const makeRecord = (
    handleChain: unknown[],
    botContextKeys?: { soul?: string; memory?: string }
  ) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the record fields read by resolveSessionInstructions.
    ({
      sessionId: SESSION,
      provider: agent === 'claude' ? 'claude' : 'pi',
      accountHome: agentSessionAccountHome(
        agent === 'claude' ? CLAUDE_STRUCTURED_AGENT : PI_RPC_AGENT,
        homeDir
      ),
      location: {
        executionHostId: 'local',
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        workspaceKind: 'folder',
        wslDistro: null
      },
      providerHandleChain: handleChain,
      ...(botContextKeys ? { botContextKeys } : {})
    }) as unknown as AgentSessionRecord
  return { homeDir, makeTracker, makeRecord }
}
