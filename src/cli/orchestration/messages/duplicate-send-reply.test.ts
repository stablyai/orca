import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_HANDLERS } from '../orchestration-handlers'

afterEach(() => vi.restoreAllMocks())

const NEXT = 'Docs already has this request, so no second message was sent.'
const ACCEPTED =
  'The same request was already accepted, so nothing new was sent. Its message is not available; it may still be on its way.'

// The host omits the message while the first send still opens its chat; a crash here exits 1 and invites a resend.
it.each([
  [[], false, `${ACCEPTED}\nduplicate=true\nNext: ${NEXT}`],
  [['full'], false, `${ACCEPTED}\nNext: ${NEXT}`],
  [[], true, `{"ok":true,"result":{"duplicate":true,"next":"${NEXT}"}}`]
])('prints a duplicate send that has no message: %j json=%s', async (view, json, expected) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const client = { call: async () => ({ result: { duplicate: true, next: NEXT } }) }
  const flags = new Map<string, string | boolean>([
    ['from', 'term_worker'],
    ['to', 'bot:Docs'],
    ['type', 'question'],
    ['subject', 'Ready?'],
    ...view.map((flag): [string, boolean] => [flag, true])
  ])

  await ORCHESTRATION_HANDLERS['orchestration send']({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with these flags only uses call.
    client: client as unknown as RuntimeClient,
    cwd: '/tmp',
    json
  })

  expect(log.mock.calls).toEqual([[expected]])
  expect(process.exitCode).toBeUndefined()
})
