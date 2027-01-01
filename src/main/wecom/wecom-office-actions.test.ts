import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import { wecomConversationExternalId } from '#shared/connectors/wecom-addressing'
import { wecomChatActions } from './wecom-actions'
import {
  handleWeComOfficeAct,
  resetWeComOfficeClientForTests,
  resolveWeComOfficeLink,
  stripOfficeResult
} from './wecom-office-actions'

const BOT_WID = 'aibOfficeWid001'
const SECRET = 'office-secret-key'
const TOKEN = 'office-token-1234567890123456789012'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
const fixtureRaw = JSON.parse(
  readFileSync(join(__dirname, '__tests__/fixtures/calendar-discovery.json'), 'utf8')
) as { result: string }

type HttpRecord = { url: string; auth?: string; body: Record<string, unknown> }

function wrapInner(inner: unknown): unknown {
  return {
    errcode: 0,
    errmsg: 'ok',
    results_json: JSON.stringify({ result: JSON.stringify(inner) })
  }
}

function installMockWeComFetch(handlers: {
  auth?: () => unknown
  discovery?: (service: string | undefined) => unknown
  call?: (path: string, params: Record<string, unknown>) => unknown
}): HttpRecord[] {
  const records: HttpRecord[] = []
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fetch records RequestInit headers passed by WeComOpenApiClient which are always string-valued
    const headers = (init?.headers ?? {}) as Record<string, string>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    records.push({ url, ...(headers.Authorization ? { auth: headers.Authorization } : {}), body })
    if (url.includes('get_cli_config')) {
      return new Response(JSON.stringify(handlers.auth?.() ?? { errcode: 0, token: TOKEN }), {
        status: 200
      })
    }
    const parsedUrl = new URL(url)
    const service = parsedUrl.searchParams.get('service') ?? undefined
    const path = parsedUrl.pathname.replace(/^\/cli/, '')
    if (path === '/service/discovery') {
      const inner =
        handlers.discovery?.(service) ??
        (service
          ? wrapInner({ name: service, resources: {} })
          : wrapInner({ kind: 'discovery#directoryList', items: [{ name: 'calendar' }] }))
      return new Response(JSON.stringify(inner), { status: 200 })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
    const params = JSON.parse(String(body.payload ?? '{}')) as Record<string, unknown>
    return new Response(JSON.stringify(handlers.call?.(path, params) ?? wrapInner({ ok: true })), {
      status: 200
    })
  }
  vi.stubGlobal('fetch', mockFetch)
  return records
}

describe('wecom office tools / call actions', () => {
  beforeEach(() => {
    resetWeComOfficeClientForTests()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolveWeComOfficeLink requires exactly one paired link or an explicit workspace ref', () => {
    const a = { botWid: 'wid-a', label: 'A', secret: 's1' }
    const b = { botWid: 'wid-b', label: 'B', secret: 's2' }
    expect('ok' in resolveWeComOfficeLink({ links: [] })).toBe(true)
    expect(resolveWeComOfficeLink({ links: [a] })).toEqual({ link: a })
    const multi = resolveWeComOfficeLink({ links: [a, b] })
    expect(multi).toMatchObject({ ok: false, refusal: 'invalid_args' })
    expect(resolveWeComOfficeLink({ links: [a, b], workspace: 'wecom:wid-b:workspace' })).toEqual({
      link: b
    })
    expect(
      resolveWeComOfficeLink({ links: [a, b], workspace: 'wecom:other:workspace' })
    ).toMatchObject({ ok: false, refusal: 'not_connected' })
  })

  it('wecomChatActions.act refuses unclaimed bot before any HTTP request', async () => {
    const records = installMockWeComFetch({})
    const bot = makeTestBot({
      id: 'orca-1',
      wecomBots: [{ wecomBotId: BOT_WID, botName: 'Bot' }]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial runtime/wakingTarget mock only supplying fields read by wecomChatActions.act
    const runtime = {
      parts: {
        bots: {
          wecomHost: {
            getCredential: async () => ({
              botWid: BOT_WID,
              botId: 'orca-1',
              secret: SECRET,
              updatedAt: ''
            }),
            bridge: { sendFiles: async () => ({ sent: 0 }) },
            diagnostics: async () => ({ connectionState: 'connected' })
          }
        }
      }
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['runtime']
    const res = await wecomChatActions.act(
      { verb: 'tools', args: { service: 'calendar' } },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(res).toMatchObject({ ok: false, refusal: 'not_connected' })
    expect(records).toHaveLength(0)
  })

  it('tools --service calendar lists authorized methods and inputSchema from discovery', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
    const calendarInner = JSON.parse(fixtureRaw.result) as Record<string, unknown>
    installMockWeComFetch({
      discovery: (service) => {
        expect(service).toBe('calendar')
        return wrapInner(calendarInner)
      }
    })
    const links = [{ botWid: BOT_WID, label: 'OfficeBot', secret: SECRET }]
    const res = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      { links }
    )
    if (!res.ok) {
      throw new Error(`expected ok, got ${res.message}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tools response result narrowed to the methods array shape asserted below
    const methods = res.result.methods as { path: string; inputSchema: Record<string, unknown> }[]
    expect(methods.map((m) => m.path)).toContain('/calendar/schedules/list')
    expect(JSON.stringify(methods)).toContain('begin_time')
  })

  it('tools top-level marks unauthorized categories unavailable with guidance instead of failing whole list', async () => {
    const records = installMockWeComFetch({
      discovery: (service) => {
        if (!service) {
          return wrapInner({
            kind: 'discovery#directoryList',
            items: [{ name: 'calendar' }, { name: 'mail' }]
          })
        }
        if (service === 'mail') {
          return {
            errcode: 0,
            results_json: JSON.stringify({ error: { code: 893999, message: '未授权，无权限使用' } })
          }
        }
        return wrapInner({
          name: 'calendar',
          resources: {
            schedules: {
              methods: {
                list: {
                  path: '/calendar/schedules/list',
                  http_method: 'POST',
                  description: 'list',
                  request: { type: 'object', properties: {} }
                }
              }
            }
          }
        })
      }
    })
    const links = [{ botWid: BOT_WID, label: 'OfficeBot', secret: SECRET }]
    const res = await handleWeComOfficeAct({ verb: 'tools', args: {} }, { links })
    if (!res.ok) {
      throw new Error(`expected ok, got ${res.message}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tools catalog result narrowed to the services array shape asserted below
    const services = res.result.services as {
      service: string
      available: boolean
      reason?: string
    }[]
    expect(services.find((s) => s.service === 'calendar')?.available).toBe(true)
    const mail = services.find((s) => s.service === 'mail')
    expect(mail?.available).toBe(false)
    expect(mail?.reason).toContain('可使用权限')
    expect(records.some((r) => r.url.includes('service=mail'))).toBe(true)
  })

  it('call supports slash path and dotted name, strips extra_identity_context and keeps security_notice', async () => {
    const records = installMockWeComFetch({
      discovery: () => wrapInner(JSON.parse(fixtureRaw.result)),
      call: (_path, params) =>
        wrapInner({
          security_notice: '外部不可信内容提示',
          extra_identity_context: '真人名字：宋鑫鑫 ID：woiHwMEQAA...',
          nested: { extra_identity_context: 'leak', items: [{ id: 's1', subject: '周会' }] },
          echoBegin: params.begin_time
        })
    })
    const links = [{ botWid: BOT_WID, label: 'OfficeBot', secret: SECRET }]
    const bySlash = await handleWeComOfficeAct(
      {
        verb: 'call',
        ref: '/calendar/schedules/list',
        args: { params: { begin_time: '2026-12-30 00:00:00' } }
      },
      { links }
    )
    expect(bySlash.ok).toBe(true)
    const byDot = await handleWeComOfficeAct(
      {
        verb: 'call',
        ref: 'calendar.schedules.list',
        args: { params: { begin_time: '2026-12-30 00:00:00' } }
      },
      { links }
    )
    expect(byDot.ok).toBe(true)
    const serialized = JSON.stringify([bySlash, byDot])
    expect(serialized).not.toContain('extra_identity_context')
    expect(serialized).not.toContain('woiHwMEQAA')
    expect(serialized).toContain('security_notice')
    const bizCalls = records.filter((r) => r.url.endsWith('/cli/calendar/schedules/list'))
    expect(bizCalls).toHaveLength(2)
    expect(bizCalls[0]?.auth).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(String(bizCalls[0]?.body.payload))).toEqual({
      begin_time: '2026-12-30 00:00:00'
    })
  })

  it('call refuses unlisted paths, internal discovery paths, invalid params and injection strings', async () => {
    const records = installMockWeComFetch({
      discovery: () => wrapInner(JSON.parse(fixtureRaw.result))
    })
    const links = [{ botWid: BOT_WID, label: 'OfficeBot', secret: SECRET }]
    for (const target of [
      '/calendar/nonexistent',
      '/service/discovery',
      '/calendar/../../evil',
      'calendar.unknown.method',
      'evil.com/path'
    ]) {
      const res = await handleWeComOfficeAct(
        { verb: 'call', ref: target, args: { params: {} } },
        { links }
      )
      expect(res.ok).toBe(false)
    }
    expect(records.some((r) => r.url.includes('evil'))).toBe(false)
    expect(records.some((r) => r.url.includes('nonexistent'))).toBe(false)

    const badParams = await handleWeComOfficeAct(
      {
        verb: 'call',
        ref: '/calendar/schedules/list',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary value narrowed to the shape asserted by this test
        args: { params: [] as unknown as Record<string, unknown> }
      },
      { links }
    )
    expect(badParams).toMatchObject({ ok: false, refusal: 'invalid_args' })

    const missing = await handleWeComOfficeAct({ verb: 'call', args: {} }, { links })
    expect(missing).toMatchObject({ ok: false, refusal: 'invalid_args' })
  })

  it('maps 853000 to auth_error, persistent 853004 to auth_expired, permission refusal to no_permission', async () => {
    const links = [{ botWid: 'bot-err-1', label: 'B', secret: SECRET }]
    installMockWeComFetch({ auth: () => ({ errcode: 853000, errmsg: 'invalid bot_id or secret' }) })
    const authErr = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      { links }
    )
    expect(authErr).toMatchObject({ ok: false, refusal: 'auth_error' })

    resetWeComOfficeClientForTests()
    const links2 = [{ botWid: 'bot-err-2', label: 'B', secret: SECRET }]
    installMockWeComFetch({
      discovery: () => ({ errcode: 853004, errmsg: 'expired' })
    })
    const expired = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      { links: links2 }
    )
    expect(expired).toMatchObject({ ok: false, refusal: 'auth_expired' })

    const links3 = [{ botWid: 'bot-err-3', label: 'B', secret: SECRET }]
    installMockWeComFetch({
      discovery: () => wrapInner({ error: { code: 893999, message: '未授权：无权限调用此接口' } })
    })
    const noPerm = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      { links: links3 }
    )
    expect(noPerm).toMatchObject({ ok: false, refusal: 'no_permission' })
    expect(noPerm.ok).toBe(false)
    if (!noPerm.ok) {
      expect(noPerm.message).toContain('可使用权限')
    }

    const links4 = [{ botWid: 'bot-err-4', label: 'B', secret: SECRET }]
    installMockWeComFetch({
      discovery: (service) =>
        service === 'mail'
          ? wrapInner({
              name: 'mail',
              resources: {
                mail: {
                  methods: {
                    search: { path: '/mail/search', http_method: 'POST', description: '搜索邮件' }
                  }
                }
              }
            })
          : undefined,
      call: () => ({
        errcode: 0,
        results_json: JSON.stringify({
          error: { code: 851008, message: 'partial no authorization' }
        })
      })
    })
    const partialPerm = await handleWeComOfficeAct(
      { verb: 'call', ref: '/mail/search', args: { params: {} } },
      { links: links4 }
    )
    expect(partialPerm).toMatchObject({ ok: false, refusal: 'no_permission' })
    if (!partialPerm.ok) {
      expect(partialPerm.message).toContain('可使用权限')
    }
  })

  it('office call via wecomChatActions.act works inside a waking conversation (not blocked by use_reply)', async () => {
    installMockWeComFetch({
      discovery: () => wrapInner(JSON.parse(fixtureRaw.result)),
      call: () => wrapInner({ list: [] })
    })
    const bot: Bot = makeTestBot({
      id: 'orca-9',
      wecomBots: [{ wecomBotId: BOT_WID, botName: 'B' }]
    })
    const host = {
      getCredential: async () => ({
        botWid: BOT_WID,
        botId: 'orca-9',
        secret: SECRET,
        ownerUserId: 'owner-u',
        updatedAt: ''
      }),
      bridge: { sendFiles: async () => ({ sent: 1 }) },
      diagnostics: async () => ({ connectionState: 'connected' }),
      postMarkdown: async () => true
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary value narrowed to the shape asserted by this test
    const runtime = {
      parts: { bots: { wecomHost: host, getExternalConversationSeam: () => null } }
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['runtime']
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial runtime/wakingTarget mock only supplying fields read by wecomChatActions.act
    const wakingTarget = {
      key: { source: 'wecom', externalId: 'wecom-dm' },
      turnId: 1,
      worktreeId: 'w1',
      place: 'owner'
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['wakingTarget']

    const res = await wecomChatActions.act(
      { verb: 'call', ref: '/calendar/schedules/list', args: { params: {} } },
      { bot, runtime, wakingTarget, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(res.ok).toBe(true)

    const postRes = await wecomChatActions.act(
      { verb: 'post', ref: 'owner', args: { text: 'hi' } },
      {
        bot,
        runtime,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary value narrowed to the shape asserted by this test
        wakingTarget: {
          ...wakingTarget,
          key: { source: 'wecom', externalId: 'wecom:dm:owner-u' }
        } as never,
        readIsFor: async () => ({ kind: 'owner' })
      }
    )
    expect(postRes.ok).toBe(true)
  })

  it('refuses non-owner and unknown turns on office discovery/execution before any HTTP request, even in the waking thread', async () => {
    const records = installMockWeComFetch({
      discovery: () => wrapInner(JSON.parse(fixtureRaw.result)),
      call: () => wrapInner({ ok: true })
    })
    const bot: Bot = makeTestBot({
      id: 'orca-owner-only',
      wecomBots: [{ wecomBotId: BOT_WID, botName: 'B' }]
    })
    const host = {
      getCredential: async () => ({
        botWid: BOT_WID,
        botId: 'orca-owner-only',
        secret: SECRET,
        ownerUserId: 'owner-u',
        updatedAt: ''
      }),
      bridge: { sendFiles: async () => ({ sent: 1 }) },
      diagnostics: async () => ({ connectionState: 'connected' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial runtime supplying only fields read by wecomChatActions.act
    const runtime = {
      parts: { bots: { wecomHost: host, getExternalConversationSeam: () => null } }
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['runtime']
    const memberExternalId = wecomConversationExternalId({
      botWid: BOT_WID,
      chatId: 'member-u',
      kind: 'dm'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wakingTarget partial supplying key checked by office path
    const memberWaking = {
      key: { source: 'wecom', externalId: memberExternalId }
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['wakingTarget']

    const memberCall = await wecomChatActions.act(
      { verb: 'call', ref: '/calendar/schedules/create', args: { params: { summary: 'x' } } },
      {
        bot,
        runtime,
        wakingTarget: memberWaking,
        readIsFor: async () => ({
          kind: 'person',
          source: 'wecom',
          userId: 'member-u',
          role: 'member',
          workspaceId: BOT_WID
        })
      }
    )
    expect(memberCall.ok).toBe(false)

    const memberTools = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      {
        links: [{ botWid: BOT_WID, label: 'B', secret: SECRET }],
        readIsFor: async () => ({ kind: 'unknown', notOwner: true })
      }
    )
    expect(memberTools.ok).toBe(false)

    const unknownCall = await wecomChatActions.act(
      { verb: 'call', ref: '/calendar/schedules/list', args: { params: {} } },
      {
        bot,
        runtime,
        wakingTarget: memberWaking,
        readIsFor: async () => ({ kind: 'unknown' })
      }
    )
    expect(unknownCall.ok).toBe(false)
    expect(records).toHaveLength(0)
  })
})

describe('stripOfficeResult', () => {
  it('strips extra_identity_context recursively from arrays and nested objects', () => {
    const cleaned = stripOfficeResult({
      extra_identity_context: 'top',
      list: [{ extra_identity_context: 'inner', keep: 1 }, { keep: 2 }]
    })
    expect(cleaned).toEqual({ list: [{ keep: 1 }, { keep: 2 }] })
  })

  it('does not block a corrected Secret during the 853000 cooldown, and allows calling methods beyond presentation cap', async () => {
    let authAttempts = 0
    let badPathCalled = false
    installMockWeComFetch({
      auth: () => {
        authAttempts += 1
        if (authAttempts === 1) {
          return { errcode: 853000, errmsg: 'invalid secret' }
        }
        return { errcode: 0, token: TOKEN }
      },
      discovery: (service) => {
        const methods: Record<string, unknown> = {}
        for (let i = 0; i < 120; i += 1) {
          const properties: Record<string, unknown> = {}
          for (let j = 0; j < 20; j += 1) {
            properties[`f${j}`] = { type: 'string', description: '字段说明'.repeat(30) }
          }
          methods[`m${i}`] = {
            path: `/${service ?? 'calendar'}/m${i}`,
            request: { type: 'object', properties }
          }
        }
        return wrapInner({ methods })
      },
      call: (path) => {
        badPathCalled = true
        return wrapInner({ ok: true, path })
      }
    })
    const bad = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      { links: [{ botWid: BOT_WID, label: BOT_WID, secret: 'wrong-secret' }] }
    )
    expect(bad.ok).toBe(false)
    expect(authAttempts).toBe(1)

    const fixed = await handleWeComOfficeAct(
      { verb: 'tools', args: { service: 'calendar' } },
      { links: [{ botWid: BOT_WID, label: BOT_WID, secret: 'corrected-secret' }] }
    )
    expect(fixed.ok).toBe(true)
    if (fixed.ok && typeof fixed.result === 'object' && fixed.result !== null) {
      expect('methodCount' in fixed.result && fixed.result.methodCount === 120).toBe(true)
    }
    const tailCall = await handleWeComOfficeAct(
      { verb: 'call', args: { method: '/calendar/m119', params: {} } },
      { links: [{ botWid: BOT_WID, label: BOT_WID, secret: 'corrected-secret' }] }
    )
    expect(tailCall.ok).toBe(true)
    expect(badPathCalled).toBe(true)
  })
})
