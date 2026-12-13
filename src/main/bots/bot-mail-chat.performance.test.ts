import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Bot } from '../../shared/bot-types'
import { botHomeMailSession } from './bot-mail-chat'

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

function makeRig(extraTabs: number, retired = false) {
  const mail = new OrchestrationDb(':memory:')
  const botFields = {
    id: 'bot-1',
    name: 'Bot 1',
    folderWorkspaceId: 'bot-home',
    agent: 'claude',
    chatSessionId: HOME,
    chatAgent: 'claude'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot fields read by botHomeMailSession.
  const bot = botFields as unknown as Bot
  const chats = new Map<string, ReturnType<typeof agentSessionConversationView>>()
  chats.set(
    HOME,
    agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId: HOME,
        location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
      })
    )
  )
  for (let i = 0; i < extraTabs; i += 1) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    chats.set(
      id,
      agentSessionConversationView(
        agentSessionRecordFixture({
          sessionId: id,
          location: { workspaceId: folderWorkspaceKey('other-workspace') }
        })
      )
    )
  }
  const retiredIds = new Set<string>(retired ? [HOME] : [])
  const publishTab = vi.fn(async () => {
    retiredIds.delete(HOME)
  })
  const listConversations = vi.fn(() => [...chats.values()])
  const revision = {}
  const store = {
    getConversation: (id: string) => chats.get(id) ?? null,
    listConversations,
    lineageRevision: () => revision,
    isSessionTabRetired: (id: string) => retiredIds.has(id),
    isSessionTabVisible: (id: string) => chats.has(id) && !retiredIds.has(id)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises botHomeMailSession against the read-side store seam.
  const host = { deps: { store } } as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(host)
  const ensureHost = vi.fn(async () => host)
  const runtimeFields = {
    bots: { list: () => [bot], setHome: vi.fn() },
    getOrchestrationDb: () => mail,
    lookAround: { botOfLook: () => null, botOfReplyOnly: () => null },
    publishStructuredAgentSessionTab: publishTab,
    chatTabPersonOf: () => 'owner',
    ensureStructuredAgentSessionHost: ensureHost
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime stub for botHomeMailSession perf contract.
  const runtime = runtimeFields as unknown as OrcaRuntimeService
  return { bot, chats, mail, publishTab, listConversations, ensureHost, runtime }
}

it('reuses a reachable Home Chat with zero tab visibility commands at N and 10N, while still reopening retired or missing Homes', async () => {
  for (const [tabs, calls] of [
    [100, 20],
    [1000, 200]
  ] as const) {
    const rig = makeRig(tabs, false)
    try {
      for (let i = 0; i < calls; i += 1) {
        expect(await botHomeMailSession(rig.runtime, rig.bot)).toBe(HOME)
      }
      expect(rig.publishTab).toHaveBeenCalledTimes(0)
      expect(rig.listConversations.mock.calls.length).toBeLessThanOrEqual(1)
    } finally {
      rig.mail.close()
    }
  }

  // Control 1: a retired Home Chat tab still falls through to ensure/republish.
  const retiredRig = makeRig(10, true)
  try {
    expect(await botHomeMailSession(retiredRig.runtime, retiredRig.bot)).toBe(HOME)
    expect(retiredRig.publishTab).toHaveBeenCalledTimes(1)
  } finally {
    retiredRig.mail.close()
  }

  // Control 2: a missing Home Chat record does not take the fast path; it falls through to replace.
  const missingRig = makeRig(10, false)
  try {
    missingRig.chats.delete(HOME)
    await expect(botHomeMailSession(missingRig.runtime, missingRig.bot)).rejects.toThrow()
    expect(missingRig.ensureHost).toHaveBeenCalled()
  } finally {
    missingRig.mail.close()
  }

  // Control 3: a Settings agent change does not reuse the Home made for the old agent.
  const mismatchRig = makeRig(10, false)
  try {
    mismatchRig.bot.agent = 'codex'
    await expect(botHomeMailSession(mismatchRig.runtime, mismatchRig.bot)).rejects.toThrow()
  } finally {
    mismatchRig.mail.close()
  }
})
