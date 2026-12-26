import { describe, expect, it } from 'vitest'
import { answerFor, toConnectorEvent } from './connector-event-wire'
import { slackActionArgs, slackBotPostBody, slackReplyBody } from './connector-slack-text'

const TABLE = [
  '| Service | Status | Report |',
  '| --- | --- | --- |',
  '| API | Healthy | <file:///Users/ada/report.md|Report> |'
].join('\n')

const CONVERTED = ['**API**', '- Status: Healthy', '- Report: Report'].join('\n')

describe('outbound Slack Markdown table formatting', () => {
  it('converts tables and redacts local paths in Slack replies and review notes, leaving GitHub untouched', () => {
    const slack = slackReplyBody({
      conversation: { source: 'slack', externalId: 'T1:C1:1.0' },
      text: TABLE,
      review: {
        summary: '',
        comments: [{ path: '/Users/ada/app.ts', line: 12, body: TABLE }]
      }
    })
    expect(slack.text).toBe(CONVERTED)
    expect(slack.review?.comments[0]).toEqual({
      path: 'app.ts',
      line: 12,
      body: CONVERTED
    })

    const githubInput = {
      conversation: { source: 'github', externalId: 'org/repo#1' },
      text: TABLE
    }
    expect(slackReplyBody(githubInput)).toBe(githubInput)
  })

  it('converts tables in Slack channel and ref bot posts, leaving Linear issue posts untouched', () => {
    expect(slackBotPostBody({ postId: 'p1', channelId: 'C123', text: TABLE }).text).toBe(CONVERTED)
    expect(slackBotPostBody({ postId: 'p2', ref: 'slack:T1:C123', text: TABLE }).text).toBe(
      CONVERTED
    )

    const linear = { postId: 'p3', issue: 'ENG-1', text: TABLE }
    expect(slackBotPostBody(linear)).toBe(linear)
  })

  it('converts tables in slackActionArgs by default and preserves them for Canvas when requested', () => {
    expect(slackActionArgs({ text: TABLE }).text).toBe(CONVERTED)
    expect(slackActionArgs({ text: TABLE }, { preserveTables: true }).text).toBe(
      ['| Service | Status | Report |', '| --- | --- | --- |', '| API | Healthy | Report |'].join(
        '\n'
      )
    )
  })

  it('converts tables in Slack turn-ended events and leaves non-Slack turn-ended events untouched', () => {
    const base = {
      kind: 'turn-ended' as const,
      worktreeId: 'wt-1',
      paneKey: 'pane-1',
      turnId: 1,
      at: 1_700_000_000_000,
      stopReason: 'success' as const,
      lastAssistantMessage: TABLE
    }

    const slackEvent = toConnectorEvent(
      { ...base, conversation: { source: 'slack', externalId: 'T1:C1:1.0' } },
      new Set()
    )
    expect(slackEvent?.kind === 'turn-ended' && slackEvent.lastAssistantMessage).toBe(CONVERTED)

    const githubEvent = toConnectorEvent(
      { ...base, conversation: { source: 'github', externalId: 'org/repo#1' } },
      new Set()
    )
    expect(githubEvent?.kind === 'turn-ended' && githubEvent.lastAssistantMessage).toBe(TABLE)
  })

  it('converts tables in answerFor for Slack replies and turn-ended events and stays idempotent', () => {
    const features = new Set(['answers.long'])
    const reply = {
      kind: 'reply' as const,
      conversation: { source: 'slack' as const, externalId: 'T1:C1:1.0' },
      deliveryIds: ['d1'],
      answerDeliveryId: 'd1',
      outcome: 'answered' as const,
      prose: TABLE
    }
    const formattedReply = answerFor(reply, features)
    expect(formattedReply.kind === 'reply' && formattedReply.prose).toBe(CONVERTED)
    expect(answerFor(formattedReply, features)).toBe(formattedReply)

    const turnEnded = {
      kind: 'turn-ended' as const,
      conversation: { source: 'slack' as const, externalId: 'T1:C1:1.0' },
      paneKey: 'pane-1',
      turnId: 1,
      at: 1_700_000_000_000,
      stopReason: 'success' as const,
      lastAssistantMessage: TABLE
    }
    const formattedTurnEnd = answerFor(turnEnded, features)
    expect(formattedTurnEnd.kind === 'turn-ended' && formattedTurnEnd.lastAssistantMessage).toBe(
      CONVERTED
    )
    expect(answerFor(formattedTurnEnd, features)).toBe(formattedTurnEnd)
  })
})
