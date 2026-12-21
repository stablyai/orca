import { expect, test } from 'vitest'
import { AgentBlindReviewParams } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { AntigravityReviewStream, antigravityFrames } from './antigravity-review'
import { captureReviewGrant, reviewAccessGrant } from './antigravity-review-grant'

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

test('Neon decodes split Unicode once and refuses malformed bytes and partial frames', async () => {
  async function* chunks(data: Buffer) {
    for (const byte of data) {
      yield Buffer.of(byte)
    }
  }
  const read = (data: Buffer) => Array.fromAsync(antigravityFrames(chunks(data)))
  await expect(read(Buffer.from('"分割😀"\n"ok"\n'))).resolves.toEqual(['分割😀', 'ok'])
  await expect(read(Buffer.from([34, 0xff, 34, 10]))).rejects.toThrow()
  await expect(read(Buffer.from([34, 34, 10, 0xe2]))).rejects.toThrow()
  await expect(read(Buffer.from('"partial"'))).rejects.toThrow()
})

test('the sandbox grant must belong to the saved subject and remain current at handoff', async () => {
  const original = {
    accessToken: 'a',
    accessTokenExpiresAt: Date.parse('2099-01-01T00:00:00Z'),
    authMethod: 'consumer',
    contents: 'raw login',
    unified: false,
    refreshToken: null,
    identity: { issuer: 'https://accounts.google.com', subject: 'a', email: null }
  } as const
  let token = 'b'
  let reply: Response | undefined
  let revision = 0
  let selected: { id: string; subject: string } | null = { id: 'selected', subject: 'a' }
  const controller = new AbortController()
  const capture = () =>
    captureReviewGrant(
      {
        selection: async () => selected,
        credential: async () => ({ ...original, accessToken: token }),
        http: {
          async fetch(_url, init) {
            const bearer = new Headers(init?.headers).get('Authorization')
            return reply ?? Response.json({ sub: bearer === 'Bearer a' ? 'a' : 'b' })
          }
        },
        revision: () => revision
      },
      controller.signal
    )
  await expect(capture()).rejects.toThrow('mismatch')
  token = 'a'
  reply = Response.json({ email: 'a@example.com', email_verified: true })
  await expect(capture()).rejects.toThrow('mismatch')
  reply = Response.json({ sub: 'a' }, { status: 403 })
  await expect(capture()).rejects.toThrow('Unconfirmed')
  reply = undefined
  const bound = await capture()
  await bound.checkAccount()
  token = 'b'
  await expect(bound.checkAccount()).rejects.toThrow('changed')
  token = 'a'
  revision++
  await expect(bound.checkAccount()).rejects.toThrow('changed')
  selected = null
  const hostLogin = await capture()
  token = 'b'
  await expect(hostLogin.checkAccount()).rejects.toThrow('changed')
  controller.abort()
  await expect(capture()).rejects.toThrow()
})
