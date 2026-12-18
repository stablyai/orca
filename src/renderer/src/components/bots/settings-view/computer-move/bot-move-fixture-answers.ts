// Shared stub RPC answers for Bot Settings computer-move component fixtures.
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { subscribeThroughCall } from '../../../../component-fixtures/fixture-runtime-subscribe'
import type { Bot } from '../../../../../../shared/bot-types'

export function botMoveFixtureAnswers(bot: Bot): Record<string, () => unknown> {
  return {
    'bots.move.preflight': () => ({
      host: {
        installationId: 'inst-local',
        computerName: 'Owner MacBook',
        accountUserId: 'acct-owner-1',
        platform: 'darwin',
        timezone: 'America/New_York'
      },
      bot: {
        id: bot.id,
        name: bot.name,
        agent: bot.agent,
        paused: bot.paused,
        projectId: bot.projectId ?? null,
        skillProjects: [],
        hasGitHub: Boolean(bot.github),
        hasGoogle: Boolean(bot.google),
        slackCount: 0,
        linearCount: 0,
        discordCount: 0,
        telegramCount: 0,
        larkCount: 0,
        hostMcpServerNames: [],
        hasProjectSecretGrants: false
      },
      activeMove: null,
      quiescenceBlockers: [],
      linkedWorkspaces: [],
      unsafeHomeEntries: []
    }),
    'bots.move.state': () => ({
      host: {
        installationId: 'inst-local',
        computerName: 'Owner MacBook',
        accountUserId: 'acct-owner-1',
        platform: 'darwin',
        timezone: 'America/New_York'
      },
      entries: []
    })
  }
}

export function stubMoveHostApi(bot: Bot, extraAnswers: Record<string, () => unknown> = {}): void {
  const unlinked = { state: async () => ({ ok: false, error: { code: 'not_linked' } }) }
  for (const api of ['botSlack', 'botLinear', 'botGitHub']) {
    Reflect.set(window.api, api, unlinked)
  }
  const answers: Record<string, () => unknown> = {
    'bots.list': () => ({ bots: [bot] }),
    'bots.share.status': () => ({ status: 'ok', value: [] }),
    'bots.groups.list': () => ({ groups: [] }),
    ...botMoveFixtureAnswers(bot),
    ...extraAnswers
  }
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    subscribe: subscribeThroughCall,
    call: async ({ method }: { method: string }) => {
      const answer = answers[method]
      return answer
        ? { ok: true, result: answer() }
        : { ok: false, error: { code: 'runtime_error', message: method } }
    }
  })
  withBotConnectorRuntime(window.api)
}
