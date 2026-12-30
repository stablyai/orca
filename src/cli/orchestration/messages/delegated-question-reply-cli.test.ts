import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../../runtime/client'
import { BOT_ITEM_HANDLERS } from '../../bots/bot-items'
import { ORCHESTRATION_HANDLERS } from '../orchestration-handlers'

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('delegated task question CLI flags & validation', () => {
  it('rejects --forward and --escalate together on orchestration reply', async () => {
    const call = vi.fn()
    const flags = new Map<string, string | boolean>([
      ['id', 'msg_1'],
      ['from', 'orca_session_id:00000000-0000-4000-8000-000000001001'],
      ['forward', true],
      ['escalate', true]
    ])
    await expect(
      ORCHESTRATION_HANDLERS['orchestration reply']({
        flags,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validation fails before RPC call.
        client: { call } as unknown as RuntimeClient,
        cwd: '/tmp',
        json: false
      })
    ).rejects.toThrow(/Choose at most one of --forward or --escalate/i)
    expect(call).not.toHaveBeenCalled()
  })

  it('requires --body for normal orchestration reply, allows optional --body for --forward/--escalate', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async (_method: string, params: Record<string, unknown>) => ({
      result: { message: { id: 'msg_reply' }, next: `ok:${String(params.action ?? 'answer')}` }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only invokes client.call.
    const client = { call } as unknown as RuntimeClient

    await expect(
      ORCHESTRATION_HANDLERS['orchestration reply']({
        flags: new Map<string, string | boolean>([
          ['id', 'msg_1'],
          ['from', 'orca_session_id:00000000-0000-4000-8000-000000001001']
        ]),
        client,
        cwd: '/tmp',
        json: false
      })
    ).rejects.toThrow(/--body/i)

    await ORCHESTRATION_HANDLERS['orchestration reply']({
      flags: new Map<string, string | boolean>([
        ['id', 'msg_1'],
        ['from', 'orca_session_id:00000000-0000-4000-8000-000000001001'],
        ['forward', true]
      ]),
      client,
      cwd: '/tmp',
      json: false
    })
    expect(call).toHaveBeenLastCalledWith(
      'orchestration.reply',
      expect.objectContaining({ id: 'msg_1', action: 'forward' })
    )

    await ORCHESTRATION_HANDLERS['orchestration reply']({
      flags: new Map<string, string | boolean>([
        ['id', 'msg_2'],
        ['from', 'orca_session_id:00000000-0000-4000-8000-000000001001'],
        ['escalate', true],
        ['body', 'Needs human sign-off']
      ]),
      client,
      cwd: '/tmp',
      json: false
    })
    expect(call).toHaveBeenLastCalledWith(
      'orchestration.reply',
      expect.objectContaining({
        id: 'msg_2',
        action: 'escalate',
        body: 'Needs human sign-off'
      })
    )
  })

  it('forwards --needs-human on bot item set', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      result: {
        item: {
          uid: 'bi_1',
          number: 7,
          version: 2,
          title: 'Deploy',
          status: 'needs_you',
          ownerBotId: 'bravo',
          ownerBotName: 'Bravo',
          assignee: { kind: 'bot', botId: 'bravo', botName: 'Bravo' },
          chat: { id: 'c1', kind: 'home', title: 'Home Chat' },
          links: [],
          createdAt: 1,
          lastActivityAt: 1
        },
        delegatedQuestion: { id: 'dq_1', status: 'escalated_needs_you' }
      }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot item set handler invokes client.call only.
    const client = { call, userDataPath: '/tmp', isRemote: false } as unknown as RuntimeClient
    await BOT_ITEM_HANDLERS['bot item set']({
      flags: new Map<string, string | boolean>([
        ['id', '7'],
        ['status', 'needs-you'],
        ['needs-human', true],
        ['comment', 'Approve prod deploy']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
    expect(call).toHaveBeenCalledWith(
      'bots.items.set',
      expect.objectContaining({
        item: '7',
        status: 'needs_you',
        needsHuman: true,
        comment: 'Approve prod deploy'
      })
    )
  })
})
