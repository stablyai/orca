import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DingTalkRestClient, isDingTalkCredentialError } from './dingtalk-rest-client'
import { DingTalkStateStore } from './dingtalk-state-store'

type Reply = { status: number; body: unknown }

function client(replies: Reply[], calls: string[] = []) {
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`)
    const next = replies.shift() ?? { status: 500, body: {} }
    return new Response(JSON.stringify(next.body), { status: next.status })
  }
  return new DingTalkRestClient({
    clientId: 'dingclient0001',
    clientSecret: 'secret',
    baseUrl: 'https://api.example.test',
    fetchImpl,
    sleep: async () => undefined
  })
}

const TOKEN = { status: 200, body: { accessToken: 't1', expireIn: 7200 } }

describe('DingTalk REST client', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

  it('treats 200 answers that list unsent people as failures, never as sent', async () => {
    const dm = { kind: 'dm' as const, staffId: 's1' }
    await expect(
      client([
        TOKEN,
        { status: 200, body: { processQueryKey: 'k', invalidStaffIdList: ['s1'] } }
      ]).sendText(dm, 'hi')
    ).rejects.toMatchObject({ code: 'invalidStaffIdList' })
    // Flow control is a rate limit: retried once, then left for the outbox to retry.
    const calls: string[] = []
    const throttled = { status: 200, body: { flowControlledStaffIdList: ['s1'] } }
    await expect(
      client([TOKEN, throttled, throttled], calls).sendText(dm, 'hi')
    ).rejects.toMatchObject({
      code: 'QpsLimit.flowControlled'
    })
    expect(calls.filter((c) => c.endsWith('batchSend'))).toHaveLength(2)
    await expect(
      client([TOKEN, { status: 200, body: { result: [{ success: false }] } }]).sendText(dm, 'hi')
    ).rejects.toMatchObject({ code: 'success_false' })
  })

  it('classifies rejected credentials apart from rate limits and refreshes an expired token once', async () => {
    const bad = client([{ status: 400, body: { code: 'invalidClientIdOrSecret' } }])
    expect(await bad.probe()).toEqual({ status: 'auth_error' })
    const limited = client([
      { status: 403, body: { code: 'Forbidden.AccessDenied.QpsLimitForApi' } }
    ])
    await expect(limited.probe()).rejects.toSatisfy((error) => !isDingTalkCredentialError(error))
    const calls: string[] = []
    const expired = client(
      [
        TOKEN,
        { status: 401, body: { code: 'InvalidAuthentication' } },
        TOKEN,
        { status: 200, body: {} }
      ],
      calls
    )
    await expired.sendText({ kind: 'group', openConversationId: 'cid' }, 'hi')
    expect(calls.filter((c) => c.endsWith('accessToken'))).toHaveLength(2)
  })

  it('never overwrites a state file it cannot read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dingtalk-state-'))
    dirs.push(dir)
    const file = join(dir, 'dingtalk-state.json')
    writeFileSync(file, JSON.stringify({ version: 2, future: true }))
    const store = new DingTalkStateStore(file, { persistDebounceMs: 1 })
    await store.load()
    store.markMessageSeen('dingclient0001', 'm1', 1_800_000_000_000)
    await store.flush()
    expect(JSON.parse(readFileSync(`${file}.newer.bak`, 'utf8'))).toEqual({
      version: 2,
      future: true
    })
  })
})
