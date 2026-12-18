import { afterEach, describe, expect, it } from 'vitest'
import {
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
  ConnectorDelivery
} from '../../shared/connectors/connector-cloud-contract'
import {
  BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED,
  botItemQuestionOriginEnabled,
  botItemQuestionPostId,
  botItemQuestionThread,
  installBotItemSlackQuestionCardsReader,
  isBotItemAskChoicePostId,
  parseBotItemAskChoice,
  slackActionRef,
  slackChannelThreadPlace,
  type OriginThread
} from './bot-item-question-origin-card'
import { botRulesSections, type BotRulesOwner } from './bot-preamble'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'

const THREAD_LINK: OriginThread = {
  source: 'slack',
  externalId: 'T1:C9:1792.9:U5',
  sessionId: 'chat-1',
  paneKey: 'pane-1',
  bot: { kind: 'bot', botId: 'b1' }
}
const THREAD_ORIGIN_URL = 'https://app.slack.com/client/T1/C9/thread/C9-1792.9'

const DM_LINK: OriginThread = { ...THREAD_LINK, externalId: 'T1:D7:D7:U5' }
const DM_ORIGIN_URL = 'https://app.slack.com/client/T1/D7'

const DM_THREAD_LINK: OriginThread = { ...THREAD_LINK, externalId: 'T1:D7:1792.9:U5' }
const DM_THREAD_ORIGIN_URL = 'https://app.slack.com/client/T1/D7/thread/D7-1792.9'

function matchOrigin(
  link: OriginThread | null = THREAD_LINK,
  startedIn: string | null = THREAD_ORIGIN_URL,
  ownerBotId = 'b1'
): OriginThread | null {
  return botItemQuestionThread(link, ownerBotId, startedIn)
}

describe('botItemQuestionOrigin gating', () => {
  afterEach(() => {
    installBotItemSlackQuestionCardsReader(() => BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED)
  })

  it('defaults the origin-card switch off while honoring live host reader and explicit overrides', () => {
    expect(BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED).toBe(false)
    expect(botItemQuestionOriginEnabled({})).toBe(false)
    expect(botItemQuestionOriginEnabled({ enabled: false })).toBe(false)
    expect(botItemQuestionOriginEnabled({ enabled: true })).toBe(true)
    expect(botItemQuestionOriginEnabled({ enabled: () => true })).toBe(true)
    installBotItemSlackQuestionCardsReader(() => true)
    expect(botItemQuestionOriginEnabled({})).toBe(true)
    expect(botItemQuestionOriginEnabled({ enabled: false })).toBe(false)
  })

  it('updates Slack-card guidance only for bot chats with a Slack connection', async () => {
    const SLACK_CARD_RULE =
      "For an item a human started in your own Slack thread or DM, Orca posts a question card there itself (don't repeat it); other items stay in Orca even if linked to Slack."
    let enabled = false
    installBotItemSlackQuestionCardsReader(() => enabled)

    // Default OFF: preamble omits the Slack-card rule.
    const offSections = botRulesSections('claude', true)
    expect(offSections.rules).not.toContain(SLACK_CARD_RULE)
    expect(offSections.rules).not.toContain("When the item's chat answers a Slack thread")

    // Toggle ON: cache key separates enabled from disabled and includes the scoped rule.
    enabled = true
    const onSections = botRulesSections('claude', true)
    expect(onSections).not.toBe(offSections)
    expect(onSections.rules).toContain(SLACK_CARD_RULE)
    expect(onSections.rules).not.toContain("When the item's chat answers a Slack thread")

    const memFs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const bot = {
      id: 'b1',
      name: 'OpsBot',
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-b1'
    }
    const slack = { teamId: 'T1', appId: 'A1' }
    let currentBot: typeof bot & BotRulesOwner = { ...bot, slack, slackApps: [] }
    const turnContext = createBotTurnContext(
      memFs,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => currentBot
    )
    const launch = (sessionId: string) =>
      botSessionInstructions(
        turnContext,
        [currentBot],
        {
          sessionId,
          provider: 'claude',
          location: { workspaceId: 'folder:folder-b1' },
          providerHandleChain: [],
          instructionsEachStart: false
        },
        '/tmp/bot-home',
        null,
        memFs
      )
    const launchPreamble = await launch('sess-1')
    expect(launchPreamble).not.toContain(SLACK_CARD_RULE)
    const keyOff = turnContext.launchedInstructions?.('sess-1')?.key
    expect(keyOff).toBeTruthy()

    const msg = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }]
    }
    expect(await turnContext.plan('sess-1', msg, keyOff)).toBeNull()
    enabled = false
    expect(await turnContext.plan('sess-1', msg, keyOff)).toBeNull()
    enabled = true

    currentBot = { ...currentBot, slackApps: [slack] }
    const onTurn = await turnContext.plan('sess-1', msg, keyOff)
    expect(onTurn?.text).toContain('[Orca rules update:')
    expect(onTurn?.text).toContain(SLACK_CARD_RULE)
    expect(onTurn?.instructionsKey).toBeTruthy()
    expect(onTurn?.instructionsKey).not.toBe(keyOff)
    onTurn?.given({ instructionsRecorded: true })

    currentBot = { ...currentBot, slackApps: [] }
    const backOffTurn = await turnContext.plan('sess-1', msg, onTurn?.instructionsKey)
    expect(backOffTurn?.text).toContain('[Orca rules update:')
    expect(backOffTurn?.text).not.toContain(SLACK_CARD_RULE)
    expect(backOffTurn?.instructionsKey).toBe(keyOff)

    currentBot = { ...bot, slack }
    const connectedPreamble = await launch('sess-2')
    expect(connectedPreamble).toContain(SLACK_CARD_RULE)
    const keyOn = turnContext.launchedInstructions?.('sess-2')?.key
    expect(keyOn).toBe(onTurn?.instructionsKey)
    expect(await turnContext.plan('sess-2', msg, keyOn)).toBeNull()

    enabled = false
    const turnedOff = await turnContext.plan('sess-2', msg, keyOn)
    expect(turnedOff?.text).toContain('[Orca rules update:')
    expect(turnedOff?.text).not.toContain(SLACK_CARD_RULE)
    expect(turnedOff?.instructionsKey).toBe(keyOff)
    turnedOff?.given({ instructionsRecorded: true })

    enabled = true
    const turnedOn = await turnContext.plan('sess-2', msg, keyOff)
    expect(turnedOn?.text).toContain(SLACK_CARD_RULE)
    expect(turnedOn?.instructionsKey).toBe(keyOn)
  })

  it('matches only when both link Slack URL and startedIn are present and byte-equal', () => {
    expect(matchOrigin(THREAD_LINK, THREAD_ORIGIN_URL)).toBe(THREAD_LINK)
    expect(matchOrigin(DM_LINK, DM_ORIGIN_URL)).toBe(DM_LINK)
    expect(matchOrigin(DM_THREAD_LINK, DM_THREAD_ORIGIN_URL)).toBe(DM_THREAD_LINK)
  })

  it('rejects null or empty startedIn, mismatched origins, bare channels, muted links, and wrong bots', () => {
    const rejected: { label: string; link: OriginThread | null; startedIn: string | null }[] = [
      { label: 'null startedIn on channel thread', link: THREAD_LINK, startedIn: null },
      { label: 'null startedIn on top-level DM', link: DM_LINK, startedIn: null },
      { label: 'null startedIn on DM thread', link: DM_THREAD_LINK, startedIn: null },
      { label: 'empty startedIn', link: THREAD_LINK, startedIn: '' },
      { label: 'null link', link: null, startedIn: THREAD_ORIGIN_URL },
      {
        label: 'bare channel',
        link: { ...THREAD_LINK, externalId: 'T1:C9:C9:U5' },
        startedIn: 'https://app.slack.com/client/T1/C9'
      },
      { label: 'muted link', link: { ...DM_LINK, muted: true }, startedIn: DM_ORIGIN_URL },
      {
        label: 'shared bot-chat link',
        link: { ...THREAD_LINK, bot: { kind: 'bot-chat', botId: 'b1' } },
        startedIn: THREAD_ORIGIN_URL
      },
      {
        label: 'other bot link',
        link: { ...THREAD_LINK, bot: { kind: 'bot', botId: 'other' } },
        startedIn: THREAD_ORIGIN_URL
      },
      {
        label: 'different DM URL',
        link: DM_LINK,
        startedIn: 'https://app.slack.com/client/T1/D8'
      },
      {
        label: 'DM thread URL for top-level DM',
        link: DM_LINK,
        startedIn: DM_THREAD_ORIGIN_URL
      },
      {
        label: 'non-Slack startedIn URL',
        link: DM_LINK,
        startedIn: 'https://github.com/org/repo/issues/1'
      },
      {
        label: 'workspace permalink instead of canonical app.slack.com URL',
        link: THREAD_LINK,
        startedIn: 'https://acme.slack.com/archives/C9/p1792900000'
      },
      {
        label: 'malformed non-numeric DM third segment',
        link: { ...DM_LINK, externalId: 'T1:D7:not-a-ts:U5' },
        startedIn: DM_ORIGIN_URL
      }
    ]

    for (const entry of rejected) {
      expect(matchOrigin(entry.link, entry.startedIn), entry.label).toBeNull()
    }
  })

  it('formats Slack action refs and identifies legacy item-ask choice postIds safely', () => {
    const threadPlace = slackChannelThreadPlace(THREAD_LINK)!
    const dmPlace = slackChannelThreadPlace(DM_LINK)!
    expect(slackActionRef(threadPlace)).toBe('slack:T1:C9:1792.9')
    expect(slackActionRef(dmPlace)).toBe('slack:T1:D7')

    const postId = botItemQuestionPostId('u1', 6)
    expect(postId).toBe('item-ask:u1:6')
    expect(isBotItemAskChoicePostId({ postId, index: 0 })).toBe(true)
    expect(parseBotItemAskChoice({ postId, index: 0 })).toEqual({
      uid: 'u1',
      askEventId: 6,
      index: 0
    })

    const hashedPostId = botItemQuestionPostId('u'.repeat(130), 6)
    expect(hashedPostId.startsWith('item-ask-')).toBe(true)
    expect(isBotItemAskChoicePostId({ postId: hashedPostId, index: 0 })).toBe(true)
    expect(parseBotItemAskChoice({ postId: hashedPostId, index: 0 })).toBeNull()
    expect(isBotItemAskChoicePostId({ postId: 'reply-123', index: 0 })).toBe(false)
  })

  it('accepts optional delivery choice and clearChoices feature in machine schemas', () => {
    expect(CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE).toBe('reply.choices.ref')
    const delivery = {
      deliveryId: 'd1',
      expiresAt: 1_800_000_000_000,
      conversation: { source: 'slack', externalId: 'T1:C9:1792.9:U5' },
      kind: 'send',
      text: 'Merge now',
      choice: { postId: 'item-ask:u1:6', index: 0 }
    }
    expect(ConnectorDelivery.parse(delivery)).toMatchObject({
      choice: { postId: 'item-ask:u1:6', index: 0 }
    })
  })
})
