import { expect, test } from 'vitest'
import { AgentBlindReviewParams } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { AntigravityReviewStream } from './antigravity-review'
import { reviewAccessGrant } from './antigravity-sandbox'

const model = 'gemini-4-neon'
const init = { model, cwd: '/review', agent: 'orca-review', permission_mode: 'strict' }
const handshake = { event: 'init', conversation_id: 'new', init }
const input = {
  event: 'step_update',
  step_update: {
    conversation_id: 'new',
    step_type: 'user_input',
    step_index: 0,
    state: 'DONE'
  }
}
const answer = {
  conversation_id: 'new',
  step_type: 'agent_response',
  step_index: 1,
  state: 'DONE',
  text_delta: 'report'
}
const result = { conversation_id: 'new', status: 'SUCCESS', response: 'report', num_turns: 1 }

test('the Antigravity request and handshake must both select the isolated Neon route', () => {
  const request = {
    agent: 'antigravity',
    model,
    effort: 'xhigh',
    packet: { brief: 'Check', artifacts: [{ name: 'a', text: 'b' }] }
  }
  expect(AgentBlindReviewParams.safeParse(request).success).toBe(true)
  for (const extra of [
    { model: 'gemini-4-neon-xhigh' },
    { effort: 'max' },
    { sessionId: 'other' },
    { settings: {} }
  ]) {
    expect(AgentBlindReviewParams.safeParse({ ...request, ...extra }).success).toBe(false)
  }
  for (const change of [
    { model: 'other' },
    { cwd: '/project' },
    { agent: 'default' },
    { permission_mode: 'auto' }
  ]) {
    const stream = new AntigravityReviewStream(model)
    expect(() => stream.accept({ ...handshake, init: { ...init, ...change } })).toThrow()
  }
})

test('a Neon report must be the complete text of one tool-free turn on the confirmed conversation', () => {
  const start = () => {
    const stream = new AntigravityReviewStream(model)
    expect(stream.accept(handshake)).toBe(true)
    expect(stream.accept(input)).toBe(false)
    return stream
  }
  const stream = start()
  stream.accept({
    event: 'step_update',
    step_update: { ...answer, state: 'ACTIVE', text_delta: 'rep' }
  })
  stream.accept({ event: 'step_update', step_update: { ...answer, text_delta: 'ort' } })
  expect(() => stream.finish()).toThrow()
  stream.accept({ event: 'result', result })
  expect(stream.finish()).toBe('report')
  expect(() => stream.accept(handshake)).toThrow()

  for (const change of [
    { step_type: 'tool' },
    { tool_name: 'manage_task' },
    { conversation_id: 'peer' },
    { step_index: 2 },
    { step_type: 'thinking' },
    { subagent_info: {} }
  ]) {
    expect(() =>
      start().accept({ event: 'step_update', step_update: { ...answer, ...change } })
    ).toThrow()
  }
  for (const change of [
    { conversation_id: 'peer' },
    { response: 'unrelated' },
    { num_turns: 2 },
    { status: 'ERROR' }
  ]) {
    const attempt = start()
    attempt.accept({ event: 'step_update', step_update: answer })
    expect(() => attempt.accept({ event: 'result', result: { ...result, ...change } })).toThrow()
  }
})

test('the guest login excludes refresh tokens, identity, raw contents and unusable credentials', () => {
  const credential = {
    accessToken: 'synthetic',
    accessTokenExpiresAt: Date.parse('2099-01-01T00:00:00Z'),
    authMethod: 'consumer',
    contents: 'raw host login',
    unified: false,
    refreshToken: 'host refresh',
    identity: { issuer: 'https://accounts.google.com', subject: 'host subject', email: null }
  } as const
  expect(JSON.parse(reviewAccessGrant(credential))).toEqual({
    auth_method: 'consumer',
    token: { access_token: 'synthetic', token_type: 'Bearer', expiry: '2099-01-01T00:00:00.000Z' }
  })
  for (const change of [
    { accessTokenExpiresAt: 0 },
    { accessTokenExpiresAt: null },
    { accessToken: '' },
    { unified: true },
    { authMethod: 'other' }
  ]) {
    expect(() => reviewAccessGrant({ ...credential, ...change })).toThrow()
  }
})
