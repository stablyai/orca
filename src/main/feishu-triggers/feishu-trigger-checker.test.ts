import { describe, expect, it } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { AutomationFeishuTrigger } from '../../shared/automation-feishu-triggers'
import {
  FeishuReadError,
  type FeishuFeed,
  type FeishuMessage,
  type FeishuPage,
  type FeishuWindow
} from './feishu-lark-cli'
import { FeishuTriggerChecker } from './feishu-trigger-checker'
import type { FeishuAutomation, FeishuBot } from './feishu-trigger-match'
import type { FeishuTriggerState } from './feishu-trigger-state'

const START = 1_800_000_000_000
const MINUTE = 60_000
const CHAT = 'oc_testGroup'
const OWNER = 'ou_testOwner'
const SENDER = 'ou_testSender'
const BOT_TARGET = { runsIn: 'new', resultsTo: 'chat' } as const

function rule(
  event: AutomationFeishuTrigger['event'],
  filters: Partial<AutomationFeishuTrigger> = {}
): AutomationFeishuTrigger {
  return { id: event, source: 'feishu', event, ...filters }
}

function automation(id: string, on: AutomationFeishuTrigger[]): FeishuAutomation {
  return { id, enabled: true, bot: { botId: id, ...BOT_TARGET }, on }
}

function message(
  id: string,
  createTime: number,
  fields: Partial<FeishuMessage> = {}
): FeishuMessage {
  return {
    message_id: `om_test${id}`,
    chat_id: CHAT,
    create_time: createTime,
    sender: { id: SENDER, sender_type: 'user' },
    mentions: [{ id: OWNER }],
    body: { content: '{"text":"Review the release"}' },
    ...fields
  }
}

function setup(automations: FeishuAutomation[]) {
  const bots: FeishuBot[] = automations.map(({ id }) => ({ id, feishu: true }))
  const requests: { profile?: string; feed: FeishuFeed; window: FeishuWindow }[] = []
  const runs: { id: string; event: AutomationRunEvent }[] = []
  const state: FeishuTriggerState = { profiles: {} }
  const control = {
    now: START,
    owner: OWNER,
    state,
    failRun: false,
    page: (_feed: FeishuFeed, _window: FeishuWindow, _profile?: string): FeishuPage => ({
      messages: []
    })
  }
  const checker = new FeishuTriggerChecker({
    automations: () => automations,
    bots: () => bots,
    api: (profile) => ({
      account: async () => ({ appId: 'cli_testApp', brand: 'feishu', ownerId: control.owner }),
      page: async (feed, window) => {
        requests.push({ profile, feed, window })
        return control.page(feed, window, profile)
      }
    }),
    runForEvent: async (id, event) => {
      if (control.failRun) {
        throw new Error('run store unavailable')
      }
      runs.push({ id, event })
    },
    readState: async () => structuredClone(control.state),
    writeState: async (state) => {
      control.state = structuredClone(state)
    },
    now: () => control.now
  })
  return { bots, checker, control, requests, runs }
}

describe('Feishu trigger checker', () => {
  it('initializes without backfill, shares a profile search and deduplicates per automation', async () => {
    const filters = { in: [CHAT], from: [SENDER], textContains: 'rElEaSe', account: 'test-profile' }
    const { checker, control, requests, runs } = setup([
      automation('test-a', [rule('mentioned', filters)]),
      automation('test-b', [rule('mentioned', filters)])
    ])
    await checker.tick()
    expect(requests).toEqual([])

    control.now += MINUTE
    control.page = () => ({
      messages: [
        message('Old', START - 1),
        message('All', START + 1, { mentions: [{ id: 'all' }] }),
        message('Self', START + 2, { sender: { id: OWNER, sender_type: 'user' } }),
        message('Bot', START + 3, { sender: { id: SENDER, sender_type: 'app' } }),
        message('Deleted', START + 4, { deleted: true }),
        message('OtherSender', START + 5, { sender: { id: 'ou_testOther', sender_type: 'user' } }),
        message('OtherChat', START + 6, { chat_id: 'oc_testOther' }),
        message('OtherText', START + 7, { body: { content: '{"text":"hello"}' } }),
        message('New', START + 8, { thread_id: 'omt_testThread' })
      ]
    })
    await checker.tick()
    expect(requests).toEqual([
      {
        profile: 'test-profile',
        feed: { kind: 'mentioned' },
        window: { from: START - MINUTE, until: START + MINUTE }
      }
    ])
    expect(runs.map(({ id, event }) => [id, event.key, event.subject])).toEqual([
      ['test-a', 'feishu:cli_testApp:om_testNew', 'feishu:oc_testGroup:thread:omt_testThread'],
      ['test-b', 'feishu:cli_testApp:om_testNew', 'feishu:oc_testGroup:thread:omt_testThread']
    ])
    control.now += MINUTE
    await checker.tick()
    expect(runs).toHaveLength(2)
  })

  it('keeps a failed direct message at the cursor and gives new rules their own baseline', async () => {
    const on = [rule('direct_message', { from: [SENDER] })]
    const { checker, control, requests, runs } = setup([automation('test-a', on)])
    await checker.tick()
    control.now += MINUTE
    control.page = () => ({
      messages: [
        message('Retry', START + 1),
        message('WrongSender', START + 2, { sender: { id: 'ou_testOther', sender_type: 'user' } })
      ]
    })
    control.failRun = true
    await checker.tick()
    expect(runs).toEqual([])

    control.failRun = false
    on.push(rule('direct_message', { id: 'later-rule', from: ['ou_testOther'] }))
    control.now += 5 * MINUTE
    await checker.tick()
    expect(requests.map(({ window }) => window.from)).toEqual([START - MINUTE, START - MINUTE])
    expect(runs.map(({ event }) => [event.triggerId, event.event, event.key])).toEqual([
      ['direct_message', 'direct_message', 'feishu:cli_testApp:om_testRetry']
    ])
  })

  it('only dispatches the owner’s own messages when they explicitly mention themselves', async () => {
    const { checker, control, runs } = setup([
      automation('test-mention', [rule('mentioned')]),
      automation('test-direct', [rule('direct_message')]),
      automation('test-group', [rule('message', { in: [CHAT] })])
    ])
    await checker.tick()
    control.now += MINUTE
    const sender = { id: OWNER, sender_type: 'user' }
    control.page = (feed) => ({
      messages:
        feed.kind === 'direct_message'
          ? [message('SelfDirect', START + 1, { sender, mentions: [] })]
          : [
              message('SelfMention', START + 1, { sender }),
              message('SelfGroup', START + 2, { sender, mentions: [] }),
              message('SelfAll', START + 3, { sender, mentions: [{ id: 'all' }] })
            ]
    })
    await checker.tick()
    expect(runs.map(({ id, event }) => [id, event.key])).toEqual([
      ['test-mention', 'feishu:cli_testApp:om_testSelfMention']
    ])
  })

  it('resumes a bounded catch-up page and routes replies only to the watched thread', async () => {
    const { checker, control, requests, runs } = setup([
      automation('test-group', [rule('message', { in: [CHAT] })]),
      automation('test-thread', [rule('message', { in: [CHAT], subject: 'om_testRoot' })])
    ])
    await checker.tick()
    control.now += 120 * MINUTE
    const from = control.now - 61 * MINUTE
    control.page = (feed, window) =>
      feed.kind === 'chat'
        ? {
            messages: [
              message('Stale', from - 1),
              message(window.pageToken ? 'Next' : 'Root', from + 10 * MINUTE),
              message('Reply', from + 10 * MINUTE, { root_id: 'om_testRoot' })
            ],
            next: window.pageToken ? undefined : 'test-page'
          }
        : { messages: [message('Reply', from + 10 * MINUTE, { root_id: 'om_testRoot' })] }

    const until = control.now
    await checker.tick()
    control.now += MINUTE
    await checker.tick()
    expect(requests.filter(({ feed }) => feed.kind === 'chat').map(({ window }) => window)).toEqual(
      [
        { from, until },
        { from, until, pageToken: 'test-page' }
      ]
    )
    expect(runs.map(({ id, event }) => [id, event.key, event.subject])).toEqual([
      ['test-group', 'feishu:cli_testApp:om_testRoot', 'feishu:oc_testGroup'],
      ['test-thread', 'feishu:cli_testApp:om_testReply', 'feishu:oc_testGroup:thread:om_testRoot'],
      ['test-group', 'feishu:cli_testApp:om_testNext', 'feishu:oc_testGroup']
    ])
  })

  it('backs off a rate-limited profile while serving a different profile', async () => {
    const { checker, control, requests, runs } = setup([
      automation('test-first', [rule('mentioned', { account: 'test-first' })]),
      automation('test-second', [rule('mentioned', { account: 'test-second' })])
    ])
    await checker.tick()
    control.now += MINUTE
    control.page = (_feed, _window, profile) => {
      if (profile === 'test-first') {
        throw new FeishuReadError('Too many requests', true)
      }
      return { messages: [message('OtherProfile', START + 1)] }
    }
    await checker.tick()
    control.now += 1
    await checker.tick()
    expect(requests.map(({ profile }) => profile)).toEqual([
      'test-first',
      'test-second',
      'test-second'
    ])
    expect(runs.map(({ id }) => id)).toEqual(['test-second'])
  })
})
