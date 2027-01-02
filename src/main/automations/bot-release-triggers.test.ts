import { expect, it } from 'vitest'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { connectorBotListFacts } from '../connector-cloud/connector-bot-list-facts'
import { assertCloudTakesTriggers, NO_CLOUD_TRIGGERS } from './bot-trigger-people'
import { assertCodeAccess } from './github-code-access'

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
    known: typeof all | null = all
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
          account: { userId: '7', login: 'maya-dev' },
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
