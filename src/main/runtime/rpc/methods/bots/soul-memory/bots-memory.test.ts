// Catches disk UTF-8 counting drift, unintended MEMORY.md edits on budget changes, and background
// look-around/tidy-up privilege escalation in bots.memory.status and bots.memory.budget.
import { assertLookAroundMayCall } from '../../../look-around-rpc-guard'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '#shared/bots/core/bot-record-schemas'
import { BOT_MEMORY_BUDGET_MAX_BYTES } from '#shared/bots/soul-memory/bot-memory-budget'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { applyBotUpdates, BotMemoryBudget } from '#shared/rpc-contract/bots-params'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcContext } from '../../../core'
import { BOT_MEMORY_METHODS } from './bots-memory'

const homes = new AsyncLocalStorage<string>()
vi.mock('../../../../../bots/workspaces/bot-home', async (importOriginal) => {
  const original = await importOriginal<{ botHomeFolder: typeof botHomeFolder }>()
  return {
    ...original,
    botsRootFolder: () => homes.getStore(),
    botHomeFolder: (bot: Parameters<typeof botHomeFolder>[0], root?: string) =>
      original.botHomeFolder(bot, root ?? homes.getStore())
  }
})

const SYNTHETIC_MEMORY = `${[
  '- 2026-12-01 Deploy on Friday · from: Slack, Dana', // 51 UTF-8 bytes
  '- 2026-12-02 发布窗口在周五 · from: 飞书, 张三', // 59 UTF-8 bytes
  '- 2026-12-03 Ship 🚀 release 👨‍👩‍👧‍👦 🇨🇳' // 66 UTF-8 bytes
].join('\n')}\n` // 176 UTF-8 bytes total

const LOOK_SESSION = '11111111-1111-4111-8111-111111111111'
const TIDY_SESSION = '22222222-2222-4222-8222-222222222222'

function methodByName(name: string) {
  const found = BOT_MEMORY_METHODS.find((entry) => entry.name === name)
  if (!found) {
    throw new Error(`Missing RPC method ${name}`)
  }
  return found
}

describe('bots.memory.status and bots.memory.budget RPC', () => {
  let tempHome: string

  beforeEach(async () => {
    tempHome = await mkdtemp(join(tmpdir(), 'orca-bot-memory-rpc-'))
    const homeWorkspace = folderWorkspaceKey('fw-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.memory.* reads only host.deps.store.getConversation via caller-bot.
    const host = {
      deps: {
        store: {
          getConversation: (sessionId: string) =>
            sessionId === LOOK_SESSION ? { location: { workspaceId: homeWorkspace } } : null
        }
      }
    } as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(host)
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rm(tempHome, { recursive: true, force: true })
  })

  it('reads on-disk UTF-8 bytes, sets/clears budget without editing MEMORY.md, and refuses background callers', async () => {
    await homes.run(tempHome, async () => {
      let bot: Bot = BotSchema.parse({
        id: 'bot-1',
        name: 'Ranger',
        hostId: 'local',
        folder: 'ranger',
        folderWorkspaceId: 'fw-1',
        agent: 'codex',
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null,
        linear: null,
        github: null,
        chatSessionId: LOOK_SESSION,
        createdAt: 1,
        updatedAt: 1
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.memory.* reads only runtime.bots and runtime.lookAround.
      const context = {
        caller: LOCAL_CLI_RPC_CALLER,
        runtime: {
          bots: {
            assertEnabled: () => {},
            list: () => [bot],
            update: async (_botId: string, edit: (current: Bot) => Partial<Bot> | null) => {
              const patch = edit(bot)
              if (patch) {
                const hostPatch: Parameters<typeof applyBotUpdates>[1] =
                  patch.memoryBudgetBytes !== undefined
                    ? { memoryBudgetBytes: patch.memoryBudgetBytes }
                    : {}
                bot = applyBotUpdates(bot, hostPatch)
              }
              return bot
            }
          },
          lookAround: {
            botOfLook: (id: string) => (id === LOOK_SESSION ? bot.id : null),
            botOfTidyUp: (id: string) => (id === TIDY_SESSION ? bot.id : null)
          }
        }
      } as unknown as RpcContext
      const invoke = async (method: string, params: Record<string, unknown>) => {
        const decl = methodByName(method)
        const parsedParams = decl.params ? decl.params.parse(params) : undefined
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invokes the named BOT_MEMORY_METHODS entry with its own parsed params.
        const handler = decl.handler as (p: unknown, c: RpcContext) => Promise<unknown>
        return handler(parsedParams, context)
      }

      const look = { orchestrationCompatibilityEvidence: { agentSessionId: LOOK_SESSION } }
      expect(() =>
        assertLookAroundMayCall(
          context.runtime,
          { ...look, method: 'bots.memory.status' },
          undefined
        )
      ).not.toThrow()
      expect(() =>
        assertLookAroundMayCall(
          context.runtime,
          { ...look, method: 'bots.memory.budget' },
          undefined,
          { botId: bot.id, bytes: 160 }
        )
      ).toThrow()
      const botDir = join(tempHome, bot.folder)
      await mkdir(botDir, { recursive: true })
      const unreadable = join(botDir, 'MEMORY.md')
      await mkdir(unreadable)
      await expect(invoke('bots.memory.status', { botId: bot.id })).rejects.toThrow('MEMORY.md')
      await expect(invoke('bots.memory.budget', { botId: bot.id, bytes: 160 })).rejects.toThrow(
        'MEMORY.md'
      )
      expect(bot.memoryBudgetBytes).toBeUndefined()
      await rm(unreadable, { recursive: true })
      expect(await invoke('bots.memory.status', { botId: bot.id })).toMatchObject({ bytes: 0 })
      const memoryPath = join(botDir, 'MEMORY.md')

      expect(await invoke('bots.memory.status', { botId: 'bot-1' })).toEqual({
        botId: 'bot-1',
        name: 'Ranger',
        bytes: 0,
        lines: 0,
        facts: 0,
        lineCap: 200,
        budgetBytes: null,
        overBudget: false,
        overBudgetBytes: 0,
        remainingBudgetBytes: null,
        overLineCap: false
      })

      await writeFile(memoryPath, SYNTHETIC_MEMORY, 'utf8')

      expect(await invoke('bots.memory.status', { callerSessionId: LOOK_SESSION })).toEqual({
        botId: 'bot-1',
        name: 'Ranger',
        bytes: 176,
        lines: 3,
        facts: 3,
        lineCap: 200,
        budgetBytes: null,
        overBudget: false,
        overBudgetBytes: 0,
        remainingBudgetBytes: null,
        overLineCap: false
      })

      expect(await invoke('bots.memory.budget', { botId: 'bot-1', bytes: 160 })).toEqual({
        botId: 'bot-1',
        name: 'Ranger',
        bytes: 176,
        lines: 3,
        facts: 3,
        lineCap: 200,
        budgetBytes: 160,
        overBudget: true,
        overBudgetBytes: 16,
        remainingBudgetBytes: 0,
        overLineCap: false,
        changed: true
      })
      expect(bot.memoryBudgetBytes).toBe(160)
      expect(await readFile(memoryPath, 'utf8')).toBe(SYNTHETIC_MEMORY)

      expect(await invoke('bots.memory.budget', { botId: 'bot-1' })).toMatchObject({
        budgetBytes: 160,
        changed: false
      })
      expect(await invoke('bots.memory.budget', { botId: 'bot-1', bytes: 160 })).toMatchObject({
        budgetBytes: 160,
        changed: false
      })
      expect(await invoke('bots.memory.budget', { botId: 'bot-1', bytes: null })).toMatchObject({
        budgetBytes: null,
        overBudget: false,
        changed: true
      })
      expect('memoryBudgetBytes' in bot).toBe(false)

      await expect(
        invoke('bots.memory.budget', { callerSessionId: LOOK_SESSION, bytes: 16000 })
      ).rejects.toThrow('Background memory upkeep cannot change the memory budget.')
      await expect(
        invoke('bots.memory.budget', {
          botId: 'bot-1',
          callerSessionId: TIDY_SESSION,
          bytes: 16000
        })
      ).rejects.toThrow('Background memory upkeep cannot change the memory budget.')
      expect(bot.memoryBudgetBytes).toBeUndefined()

      for (const invalid of [0, -1, 12.5, BOT_MEMORY_BUDGET_MAX_BYTES + 1, '16000']) {
        expect(BotMemoryBudget.safeParse({ botId: 'bot-1', bytes: invalid }).success).toBe(false)
      }
    })
  })
})
