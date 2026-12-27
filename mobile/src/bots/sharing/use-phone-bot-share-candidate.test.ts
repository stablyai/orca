import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  usePhoneBotShareCandidate,
  type PhoneShareCandidateState
} from './use-phone-bot-share-candidate'

const request = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({})))
vi.mock('./bot-share-operations', () => ({
  botSharePrepare: { request, interpret: () => ({ candidate: {} }) }
}))
vi.mock('./bot-share-copy', () => ({ botShareErrorMessage: String }))

let rendered: ReactTestRenderer | null = null
afterEach(() => act(() => rendered?.unmount()))

it('builds a publish retry from what the owner changed while publishing', async () => {
  const states: PhoneShareCandidateState[] = []
  const client = createFakeRpcClient()
  const Sheet = () => {
    states.push(usePhoneBotShareCandidate(client, 'b1', 'defaults'))
    return null
  }
  const now = () => states[states.length - 1]
  await act(async () => void (rendered = create(createElement(Sheet))))
  await act(async () => void (await now().select({ memory: ['tides'] })))

  const pressed = now()
  await act(async () => void (await now().select({ memory: [] })))
  act(() => now().setNote('Ask Mina'))
  await act(async () => void (await pressed.select({}, { setupNote: '' })))

  expect(request.mock.lastCall?.[1]).toMatchObject({ memory: [], setupNote: '' })
  expect(now().selection).toEqual({ memory: [] })
  expect(pressed.latestNote()).toBe('Ask Mina')
})
