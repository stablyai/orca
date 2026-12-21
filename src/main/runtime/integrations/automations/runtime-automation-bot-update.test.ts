import { describe, expect, it } from 'vitest'
import type { AutomationEventTrigger } from '../../../../shared/automation-event-triggers'
import type {
  Automation,
  AutomationBotTarget
} from '../../../../shared/automations/automation-definition'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { botAutomationCreateRules, patchBotAutomationUpdate } from './runtime-automation-bot-update'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'

const limited = makeTestBot({
  id: 'bot-1',
  name: 'Ada',
  github: { repos: [{ fullName: 'acme/web' }] }
})
const everywhere = makeTestBot({ id: 'bot-2', name: 'Bo', github: {} })
const REPO_IDS: Record<string, string> = { 'acme/web': '777', 'acme/api': '888' }

// A cloud that takes every rule and names a repository by its GitHub id, as the hosted one does.
const lookups = {
  cloudTriggers: () => ({
    own: true,
    github2: true,
    workflows: true,
    ciFinished: true,
    except: true,
    project: true
  }),
  triggerPeople: () => null,
  placeRefs: () => async (_botId: string, _source: string, _role: string, value: string) => ({
    ref: `github:42:${REPO_IDS[value]}`,
    label: value
  }),
  botChat: async () => null,
  webhooks: { hearing: (bot: typeof limited) => bot }
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the save path reads only these lookups.
const savePath = lookups as unknown as Parameters<typeof botAutomationCreateRules>[0]

const commentIn = (repo: string): AutomationEventTrigger => ({
  id: 'rule-1',
  source: 'github',
  event: 'comment',
  in: [repo]
})

describe('saving a bot automation for a bot limited to some GitHub repositories', () => {
  const create = (on: AutomationEventTrigger[]) =>
    botAutomationCreateRules(
      savePath,
      limited,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `on` and `bot` are read.
      { on } as RuntimeAutomationCreateInput
    )

  it("refuses a new rule in a repository the bot doesn't listen to, and takes one it does", async () => {
    await expect(create([commentIn('acme/api')])).rejects.toThrow(
      "acme/api isn't among the GitHub repositories Ada listens to"
    )
    const saved = await create([commentIn('acme/web')])
    expect(saved.on?.[0]).toMatchObject({ in: ['github:42:777'] })
  })

  it('refuses the saved rules of an automation moved to the bot, and rules edited in place', async () => {
    const store = {
      getSettings: () => ({}),
      getBots: () => [limited, everywhere]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these store members are read.
    const runtimeStore = store as unknown as RuntimeStore
    const target: AutomationBotTarget = { botId: 'bot-2', runsIn: 'new', resultsTo: 'chat' }
    const saved = {
      on: [{ ...commentIn('github:42:888'), names: { 'github:42:888': 'acme/api' } }],
      bot: target
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `on`, `bot` and `agentId` are read.
    const current = saved as unknown as Automation & { bot: AutomationBotTarget }
    const update = (updates: RuntimeAutomationUpdateInput, on?: AutomationEventTrigger[]) =>
      patchBotAutomationUpdate(savePath, runtimeStore, current, updates, {
        ...(updates.bot ? { bot: updates.bot } : {}),
        ...(on ? { on } : {})
      })

    // The same rules, kept, are fine while their bot hears every repository.
    await expect(update({ name: 'renamed' })).resolves.toBeUndefined()
    await expect(update({ bot: { ...target, botId: 'bot-1' } })).rejects.toThrow(
      "acme/api isn't among the GitHub repositories Ada listens to"
    )
    const mine: AutomationBotTarget = { ...target, botId: 'bot-1' }
    await expect(
      update({ bot: mine, on: [commentIn('acme/web')] }, [commentIn('acme/web')])
    ).resolves.toBeUndefined()
    await expect(
      update({ bot: mine, on: [commentIn('acme/api')] }, [commentIn('acme/api')])
    ).rejects.toThrow()
  })
})
