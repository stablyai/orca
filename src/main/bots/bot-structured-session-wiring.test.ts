import { describe, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { launchToolsRefreshDue } from '../native-chat/agent-session-wire/delivery/structured-agent-session-delivery-loop-deps'
import { retireOutgrownStructuredAgentSessionChild } from '../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'
import { makeTestBot } from './bot.test-fixture'
import { createBotMemoryRecord } from './bot-memory-record'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'

type OutgrownSession = NonNullable<Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]>

function idleOutgrownSession(): OutgrownSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement reads only the child's identity, phase, fence, close, revision and these journal reads.
  return {
    child: { phase: 'ready', fence: 1 },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'e', sequence: 1 }),
      physicalCursor: () => ({ epoch: 'e', sequence: 1 }),
      reads: {
        outgrownChild: async () => ({
          signedOut: false,
          usageLimited: false,
          nextMessage: null,
          newestTurnCompletedAt: undefined
        })
      }
    }
  } as unknown as OutgrownSession
}

async function runRetirement(
  sessionId: string,
  launchToolsChanged: () => Promise<boolean>
): Promise<boolean> {
  let stopped = false
  await retireOutgrownStructuredAgentSessionChild(sessionId, idleOutgrownSession(), {
    work: {
      currentWork: async () => ({
        kind: 'child-work',
        working: false,
        activeTurn: false,
        actionablePrompt: false,
        newestTurnCompletedAt: undefined
      }),
      childWork: () => [],
      childWorkOpen: () => false,
      providerHoldsDispatch: () => false
    },
    launchToolsChanged,
    stopAgent: async (_id, onlyIf) => {
      stopped = !onlyIf || onlyIf()
    },
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  return stopped
}

describe('botStructuredSessionWiring launch change retirement', () => {
  it('marks a live session outgrown when bot.launch changes, and clears after relaunch', async () => {
    let bot = makeTestBot({
      id: 'bot-hb',
      agent: 'antigravity',
      folderWorkspaceId: 'home-hb',
      launch: { model: 'gemini-4-neon' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const sessionId = 'bot-home-session-1'
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    const record = {
      ...base,
      provider: 'antigravity' as const,
      location: { ...base.location, workspaceId: home, workspaceKind: 'folder' as const }
    }

    const wiring = botStructuredSessionWiring({
      store: () => ({
        getBots: () => [bot],
        getRepos: () => [],
        getProjects: () => [],
        getProjectHostSetups: () => []
      }),
      bots: {
        endFirstRun: async () => {},
        memory: createBotMemoryRecord({
          readText: async () => null,
          replaceText: async () => false,
          writeText: async () => true
        })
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
      turnReplied: () => {}
    })

    const refreshDue = launchToolsRefreshDue(wiring.launchTools, async () => false)!

    // Initial launch captures the bot's current launch seed.
    await wiring.prepareSessionLaunch(record, '/tmp/home-hb')
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
    expect(await refreshDue(sessionId, 'm1')).toBe('not-due')
    expect(await runRetirement(sessionId, () => wiring.launchTools.changed(sessionId))).toBe(false)

    // Owner switches the bot's model in settings.
    bot = { ...bot, launch: { model: 'gemini-4-hydrogen' } }
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'm2')).toBe('due')
    expect(await runRetirement(sessionId, () => wiring.launchTools.changed(sessionId))).toBe(true)

    // Next turn relaunches the child, updating the snapshot so subsequent turns do not retire again.
    await wiring.prepareSessionLaunch(record, '/tmp/home-hb')
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
    expect(await refreshDue(sessionId, 'm3')).toBe('not-due')
    expect(await runRetirement(sessionId, () => wiring.launchTools.changed(sessionId))).toBe(false)

    // Switching the bot to a different agent (clearing launch) does not retire the old-provider session.
    bot = { ...bot, agent: 'codex', launch: undefined }
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
  })
})
