import { expect, it } from 'vitest'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { connectorBotListFacts } from '../connector-cloud/connector-bot-list-facts'
import { assertCloudTakesTriggers, NO_CLOUD_TRIGGERS } from './bot-trigger-people'
import { assertCodeAccess } from './github-code-access'
import type { Automation, AutomationUpdateInput } from '#shared/automations/automation-definition'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { patchBotAutomationUpdate } from '../runtime/integrations/automations/runtime-automation-bot-update'

// Broken, an automation is saved that never starts: GitHub sends no releases to an app that may not read code.
it('offers and saves github.release_published only where Orca Cloud says it sends it', () => {
  const offered = (...features: string[]) =>
    connectorBotListFacts(
      {
        status: () => 'ok',
        cloudFeatures: () => new Set(features),
        needsSignIn: () => false,
        takesThreadReplies: () => true
      },
      null
    ).githubReleases
  expect(offered('triggers.github2', 'triggers.workflows', 'triggers.ci_finished')).toBe(false)
  expect(offered('triggers.releases')).toBe(true)

  const rule: AutomationEventTrigger = {
    id: 't1',
    source: 'github',
    event: 'release_published',
    in: ['acme/web']
  }
  const others = { ...NO_CLOUD_TRIGGERS, github2: true, workflows: true, ciFinished: true }
  expect(() => assertCloudTakesTriggers(others, [rule])).toThrow(/release_published/)
  expect(() => assertCloudTakesTriggers({ ...others, releases: true }, [rule])).not.toThrow()
})

// Broken, a rule is saved for an account that never let the app read code, and GitHub stays silent.
it('saves a release rule only for accounts that let the app read code, unknown counting as not', async () => {
  const at = (installationId: string, accountLogin: string, codeAccess?: 'read' | 'write') => ({
    installationId,
    accountLogin,
    repositories: null,
    codeAccess,
    settingsUrl: `https://github.com/organizations/${accountLogin}/settings/installations/${installationId}`
  })
  const all = [at('42', 'acme', 'read'), at('43', 'initech')]
  const installUrl = 'https://github.com/apps/orca-bots/installations/new'
  const save = (
    place: string | null,
    removed: string[] = [],
    savedPlace: string | null = null,
    known: typeof all | null = all,
    account: { userId: string; login: string } | null = { userId: '7', login: 'maya-dev' }
  ) => {
    const rule: AutomationEventTrigger = {
      id: 't1',
      source: 'github',
      event: 'release_published',
      ...(place ? { in: [place] } : {})
    }
    const bot = { github: { removedInstallationIds: removed } }
    return assertCodeAccess(
      async () =>
        known && {
          account,
          defaultBotId: null,
          installUrl,
          installations: known
        },
      bot,
      [rule],
      savedPlace ? [{ ...rule, in: [savedPlace] }] : []
    )
  }
  await save('github:42:500')
  await save('Acme/web')
  // A bot's own computer in the cloud hears of its installations, not of whom its owner is there.
  await save('github:42:500', [], null, all, null)
  await expect(save('github:43:501')).rejects.toThrow(
    /initech .*https:\/\/github\.com\/organizations\/initech\/settings\/installations\/43/
  )
  await expect(save('initech/app')).rejects.toThrow(/initech/)
  // No owner can approve where the bot isn't: it says where to add it.
  await expect(save('github:99:1')).rejects.toThrow(installUrl)
  // Everywhere the bot is: one account without the right is enough, unless the bot was taken off it.
  await expect(save(null)).rejects.toThrow(/initech/)
  await save(null, ['43'])
  await expect(save(null, [], null, [])).rejects.toThrow(installUrl)
  // The cloud can't say now: what it said before may have been taken back.
  await expect(save('github:42:500', [], null, null)).rejects.toThrow(/Try again/)
  // One saved before can still be paused or renamed, but not moved to another account.
  await save('github:43:501', [], 'github:43:501')
  await expect(save('github:43:501', [], 'github:42:500')).rejects.toThrow(/initech/)
})

// Broken, a release rule moves to a bot that hears an account without the right, and never starts there.
it('asks for the right again when the automation moves to another bot, and not when it stays', async () => {
  const rule: AutomationEventTrigger = { id: 't1', source: 'github', event: 'release_published' }
  const bots = [
    { id: 'ranger', agent: 'claude', github: { removedInstallationIds: ['43'] } },
    { id: 'scout', agent: 'claude', github: {} }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a target edit reads only the bots of the store.
  const store = { getSettings: () => ({}), getBots: () => bots } as unknown as RuntimeStore
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a target edit reads only the target and the rules.
  const current = {
    bot: { botId: 'ranger', runsIn: 'new', resultsTo: 'none' },
    agentId: 'claude',
    on: [rule]
  } as unknown as Automation & { bot: AutomationBotTarget }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no chat or place is looked up here.
  const lookups = {
    webhooks: { hearing: (one: unknown) => one },
    botChat: async () => null,
    placeRefs: () => ({}),
    cloudTriggers: () => ({ ...NO_CLOUD_TRIGGERS, github2: true, releases: true }),
    triggerPeople: () => null,
    localTriggerRefs: async (_bot: unknown, on: unknown) => on,
    gitHubState: async () => ({
      account: null,
      defaultBotId: null,
      installUrl: 'https://github.com/apps/orca-bots',
      installations: [
        { installationId: '42', accountLogin: 'acme', repositories: null, codeAccess: 'read' },
        { installationId: '43', accountLogin: 'initech', repositories: null }
      ]
    })
  } as unknown as Parameters<typeof patchBotAutomationUpdate>[0]
  const moveTo = (botId: string, on?: AutomationEventTrigger[]) => {
    const bot: AutomationBotTarget = { botId, runsIn: 'new', resultsTo: 'none' }
    const patch: AutomationUpdateInput = { bot, ...(on ? { on } : {}) }
    return patchBotAutomationUpdate(lookups, store, current, { bot, ...(on ? { on } : {}) }, patch)
  }
  await moveTo('ranger')
  await expect(moveTo('scout')).rejects.toThrow(/initech/)
  await expect(moveTo('scout', [rule])).rejects.toThrow(/initech/)
})
