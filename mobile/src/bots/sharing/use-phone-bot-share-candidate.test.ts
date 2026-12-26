// Costly regression: a share that stays blocked after its secret is gone, or publishes on an old check.
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { scanBotText } from '../../../../src/shared/bots/sharing/bot-text-scan'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { usePhoneBotShareCandidate } from './use-phone-bot-share-candidate'

const SECRET = 'Tide table key: xoxb-1234567890-invented'

/** What the host answers: the note it was sent, scanned. */
function prepared(setupNote: string) {
  const flags = scanBotText(setupNote).map((flag) => ({ where: 'bot.json#setupNote', ...flag }))
  return {
    candidate: {
      candidateId: `for ${setupNote}`,
      botDigest: 'digest',
      blocked: flags.some((flag) => flag.kind === 'secret'),
      bot: { purpose: '', setupNote, tools: [], schedules: [], eventSuggestions: [] },
      leftOut: [],
      notIncluded: [],
      available: {
        soulLines: 1,
        skills: [],
        schedules: [],
        eventSuggestions: [],
        tools: [],
        memory: []
      },
      automationIds: { schedules: [], eventSuggestions: [] },
      flags
    }
  }
}

function open() {
  const client: FakeRpcClient = createFakeRpcClient()
  let state: ReturnType<typeof usePhoneBotShareCandidate>
  function Sheet() {
    state = usePhoneBotShareCandidate(client, 'harbor', 'defaults')
    return null
  }
  act(() => {
    create(createElement(Sheet))
  })
  const askedNote = (): string => {
    const params = client.requests.at(-1)?.args[1]
    return params && typeof params === 'object' && 'setupNote' in params
      ? String(params.setupNote)
      : ''
  }
  return {
    now: () => state,
    asked: () => client.requests.length,
    answer: () =>
      act(async () => {
        client.requests.at(-1)?.resolve({
          id: 'r',
          ok: true,
          result: prepared(askedNote()),
          _meta: { runtimeId: 'r' }
        })
      })
  }
}

it('can publish once the secret is deleted from the setup note', async () => {
  const { now, asked, answer } = open()
  await answer()
  act(() => now().setNote(SECRET))
  act(() => now().recheckNote())
  await answer()
  expect(now().candidate?.blocked).toBe(true)

  act(() => now().setNote('Tide table: ask Mina'))
  act(() => now().recheckNote())
  expect(now().committed).toBe(false)
  await answer()
  expect(now().committed).toBe(true)
  expect(now().candidate?.blocked).toBe(false)

  const checks = asked()
  act(() => now().recheckNote())
  expect(asked()).toBe(checks)
})

it('blocks publishing once a secret is typed into the setup note', async () => {
  const { now, asked, answer } = open()
  await answer()
  act(() => now().setNote('Tide table: ask Mina'))
  act(() => now().recheckNote())
  await answer()
  expect(now().candidate?.blocked).toBe(false)

  act(() => now().setNote(SECRET))
  act(() => now().recheckNote())
  expect(now().committed).toBe(false)
  await answer()
  expect(now().committed).toBe(true)
  expect(now().candidate?.blocked).toBe(true)

  const checks = asked()
  act(() => now().recheckNote())
  expect(asked()).toBe(checks)
})
