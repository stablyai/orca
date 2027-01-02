import { expect, it } from 'vitest'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { connectorBotListFacts } from '../connector-cloud/connector-bot-list-facts'
import { assertCloudTakesTriggers, NO_CLOUD_TRIGGERS } from './bot-trigger-people'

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
