import { describe, expect, it, vi } from 'vitest'
import { ConnectorDelivery } from '../../shared/connectors/connector-cloud-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { triggerRunEvent } from './connector-triggers'
import { manualRunOccurrence } from '../automations/automation-rerun'
import { botTakesSavedEvent, savedEventRefusal } from '../automations/bot-automation-github-repos'
import { sendRunAgain } from '../runtime/rpc/methods/bots-run-send-again'
import { botConversations } from '../bots/bot-conversations'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { botChatFor } from '../external-conversations/external-conversation-bots'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'

const AUTOMATION: Pick<Automation, 'id' | 'bot' | 'on'> = {
  id: 'auto-1',
  bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
  on: [{ id: 'rule-1', source: 'github', event: 'comment' }]
}

function commentIn(place: string) {
  const delivery = ConnectorDelivery.parse({
    kind: 'trigger',
    deliveryId: 'del-1',
    seq: 1,
    expiresAt: 2_000_000,
    conversation: { source: 'github', externalId: `${place}#5` },
    automationId: 'auto-1',
    triggerId: 'rule-1',
    botId: 'bot-1',
    event: { key: 'c:1', occurredAt: 1_000_000, actorId: '100', place }
  })
  if (delivery.kind !== 'trigger') {
    throw new Error('not a trigger delivery')
  }
  return delivery
}

const limited = makeTestBot({ github: { repos: [{ fullName: 'acme/web' }] } })

describe('GitHub work for a bot limited to some repositories', () => {
  it("never starts its automation on another repository's event", () => {
    expect(triggerRunEvent([AUTOMATION], [limited], commentIn('acme/web'))).not.toBeNull()
    expect(triggerRunEvent([AUTOMATION], [limited], commentIn('acme/api'))).toBeNull()
  })

  it("never starts it again on a saved event from a repository it doesn't listen to", () => {
    const ranOn = (repo: string, occurredAt: number) => ({
      id: repo,
      status: 'completed',
      trigger: 'event',
      scheduledFor: occurredAt,
      event: {
        triggerId: 'rule-1',
        source: 'github',
        event: 'comment',
        key: repo,
        subject: `${repo}#5`,
        occurredAt
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these run fields are read.
    const runs = [ranOn('acme/web', 1), ranOn('acme/api', 2)] as unknown as AutomationRun[]
    const start = (bot: typeof limited, rerunRunId?: string) =>
      manualRunOccurrence(
        { listAutomationRuns: () => runs, getBots: () => [bot] },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `id`, `bot` and `on` are read.
        AUTOMATION as Automation,
        undefined,
        rerunRunId
      )[2]?.subject

    expect(start(makeTestBot({ github: {} }), 'acme/api')).toBe('acme/api#5')
    expect(() => start(limited, 'acme/api')).toThrow('acme/api')
    expect(start(limited, 'acme/web')).toBe('acme/web#5')
    // Run now replays the latest event the bot still takes.
    expect(start(limited)).toBe('acme/web#5')
  })

  it('keeps taking the saved event of a chosen repository renamed since, by the id the cloud named', () => {
    const renamed = makeTestBot({ github: { repos: [{ fullName: 'acme/old', repoId: '777' }] } })
    const delivery = commentIn('acme/web')
    const pr = { repoId: '777', number: 5, headRef: 'fix', headSha: 'a'.repeat(40) }
    const event = triggerRunEvent([AUTOMATION], [renamed], {
      ...delivery,
      event: { ...delivery.event, webhook: undefined, pr }
    })
    expect(event && botTakesSavedEvent(renamed, event)).toBe(true)
  })

  it("never sends a run's saved event again from its card, nor spends its one try, once refused", async () => {
    const claim = vi.fn(() => true)
    const card = {
      kind: 'automation-run-not-started' as const,
      run: {
        runId: 'run-1',
        automation: { id: 'auto-1', name: 'Watch', bot: AUTOMATION.bot },
        trigger: 'event' as const,
        event: { source: 'github' as const, event: 'comment', occurredAt: 1, place: 'acme/api#5' },
        instructionsLength: 0
      },
      actsFor: [],
      error: 'unreachable',
      text: 'Look',
      at: 1
    }
    const journal = {
      reads: { runMentions: async () => ({ items: [{ body: card }], sent: [] }) },
      queuedMessages: { list: async () => [] }
    }
    const again = (bot: typeof limited) =>
      sendRunAgain(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these journal reads are used.
          host: { conversation: async () => ({ journal }) } as unknown as Parameters<
            typeof sendRunAgain
          >[0]['host'],
          refusal: (run) => savedEventRefusal(bot, run.event),
          claim,
          send: async () => ({ sessionId: 'chat' })
        },
        { botId: 'bot-1', sessionId: 'chat', runId: 'run-1' }
      )
    await expect(again(limited)).rejects.toThrow('acme/api')
    expect(claim).not.toHaveBeenCalled()
    await expect(again(makeTestBot({ github: {} }))).resolves.toEqual({ sessionId: 'chat' })
  })

  it("refuses a mention or reply in another repository's thread", () => {
    const bots = botConversations({
      bots: { enabled: () => true, list: () => [limited] },
      ensureChat: async () => 'chat',
      startSession: async () => 'chat',
      botWork: { pullRequests: async () => [] },
      launchOptions: () => ({})
    })
    const at = (externalId: string) => ({ key: { source: 'github' as const, externalId } })
    expect(bots.refusal('bot-1', at('acme/web#5'))).toBeNull()
    expect(bots.refusal('bot-1', at('acme/api#5'))).toBe('github_repo_not_chosen')
    expect(bots.refusal('bot-1', { key: { source: 'slack', externalId: 'T1:C1:1.0' } })).toBeNull()
    // A new request it can't place is refused; an answer in a thread it already took is not,
    // unless that thread is known to be in a repository taken off it.
    expect(bots.refusal('bot-1', at('opaque-id'))).toBe('github_repo_not_chosen')
    expect(bots.refusal('bot-1', { ...at('opaque-id'), admitted: true })).toBeNull()
    expect(bots.refusal('bot-1', { ...at('acme/api#5'), admitted: true })).toBe(
      'github_repo_not_chosen'
    )
    // A choice saved by name alone can't be compared with a ref that names only GitHub's id.
    expect(bots.refusal('bot-1', at('github:issue:777:5'))).toBe('github_repo_not_chosen')
    expect(bots.refusal('bot-1', { ...at('github:issue:777:5'), admitted: true })).toBeNull()
  })

  it("never takes an answer's leniency from a delivery's own fields", async () => {
    const bots = botConversations({
      bots: { enabled: () => true, list: () => [limited] },
      ensureChat: async () => 'chat',
      startSession: async () => 'chat',
      botWork: { pullRequests: async () => [] },
      launchOptions: () => ({})
    })
    // A delivery's fields as a looser peer could send them: `admitted` among them.
    const smuggled = { memorySource: 'thread', admitted: true }
    const chat = await botChatFor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot is refused before the store is read.
      {} as ExternalConversationLinkStore,
      bots,
      { source: 'github', externalId: 'opaque-id' },
      { kind: 'bot', botId: 'bot-1' },
      smuggled
    )
    expect(chat).toEqual({ outcome: 'refused', reason: 'github_repo_not_chosen' })
  })
})
