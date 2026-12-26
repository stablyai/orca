// @vitest-environment happy-dom
// Costly regression: a share that stays blocked after its secret is gone, or publishes on an old check.
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { scanBotText } from '#shared/bots/sharing/bot-text-scan'
import { useBotShareCandidate } from './use-bot-share-candidate'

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

const asks: { note: string; answer: () => void }[] = []

function open() {
  vi.stubGlobal('api', {
    runtime: {
      call: ({ params }: { params: { setupNote?: string } }) =>
        new Promise((resolve) => {
          const note = params.setupNote ?? ''
          asks.push({ note, answer: () => resolve({ ok: true, result: prepared(note) }) })
        })
    }
  })
  const { result } = renderHook(() =>
    useBotShareCandidate({ hostId: 'local', id: 'harbor' }, 'defaults')
  )
  return () => result.current
}

const answer = () =>
  act(async () => {
    asks.at(-1)?.answer()
  })

afterEach(() => {
  asks.length = 0
  vi.unstubAllGlobals()
})

it('can publish once the secret is deleted from the setup note', async () => {
  const now = open()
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

  const checks = asks.length
  act(() => now().recheckNote())
  expect(asks.length).toBe(checks)
})

it('blocks publishing once a secret is typed into the setup note', async () => {
  const now = open()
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

  const checks = asks.length
  act(() => now().recheckNote())
  expect(asks.length).toBe(checks)
})
