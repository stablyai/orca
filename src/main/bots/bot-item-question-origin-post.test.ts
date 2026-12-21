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

  it('refreshes a running chat only when Slack cards change for that bot', async () => {
    let enabled = false
    installBotItemSlackQuestionCardsReader(() => enabled)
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
    const currentBot = { ...bot, slack, slackApps: new Array<typeof slack>() }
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
    const sessionId = 'sess-1'
    await botSessionInstructions(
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
    const keyOff = turnContext.launchedInstructions?.(sessionId)?.key
    expect(keyOff).toBeTruthy()
    const msg = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }]
    }
    enabled = true
    expect(await turnContext.plan(sessionId, msg, keyOff)).toBeNull()

    currentBot.slackApps.push(slack)
    const connected = await turnContext.plan(sessionId, msg, keyOff)
    expect(connected?.instructionsKey).toBeTruthy()
    expect(connected?.instructionsKey).not.toBe(keyOff)
    connected?.given({ instructionsRecorded: true })
    expect(await turnContext.plan(sessionId, msg, connected?.instructionsKey)).toBeNull()

    currentBot.slackApps = []
    const disconnected = await turnContext.plan(sessionId, msg, connected?.instructionsKey)
    expect(disconnected?.instructionsKey).toBe(keyOff)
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
