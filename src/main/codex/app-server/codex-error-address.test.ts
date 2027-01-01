import { expect, it } from 'vitest'
import { codexErrorText, codexEventWithoutAddress } from './codex-error-address'

// Chat rows are saved, and sent to paired computers and phones.
it("keeps an own provider's address out of a failed turn and leaves OpenAI's text alone", () => {
  const own =
    'unexpected status 401: bad key, url: http://gw.corp:8443/v1/responses?ids=a,b(c)&key=K, cf-ray: 1'
  const openai = 'unexpected status 503, url: https://chatgpt.com/backend-api/codex/responses'
  const error = {
    message: own,
    additionalDetails: 'failed for url (wss://gw.corp/v1?ids=a,b(c)&key=K)'
  }
  const clean = {
    message: 'unexpected status 401: bad key, url: [address hidden], cf-ray: 1',
    additionalDetails: 'failed for url ([address hidden])'
  }

  expect(codexEventWithoutAddress('error', { turnId: 't', error })).toEqual({
    turnId: 't',
    error: clean
  })
  expect(codexEventWithoutAddress('turn/completed', { turn: { id: 't', error } })).toEqual({
    turn: { id: 't', error: clean }
  })
  const kept = { error: { message: openai } }
  expect(codexEventWithoutAddress('error', kept)).toEqual(kept)
  expect(codexErrorText('429, url: https://me:PW@api.openai.com/v1/responses?key=K, id: 1')).toBe(
    '429, url: https://api.openai.com/v1/responses, id: 1'
  )
  expect(codexErrorText('{"upstream":"https://me:PW@gw.corp/v1?key=K","status":502}')).toBe(
    '{"upstream":"[address hidden]","status":502}'
  )
  for (const text of [
    'Please check https://status.openai.com.',
    'failed for url (https://api.openai.com)',
    'unexpected status 503, url: https://chatgpt.com, id: 1',
    'see https://github.com;'
  ]) {
    expect(codexErrorText(text)).toBe(text)
  }
})
