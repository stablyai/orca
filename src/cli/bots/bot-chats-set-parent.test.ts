import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_HANDLER_GROUPS } from './bot-handler-groups'
import { BOT_HANDLERS } from './bot'
import { formatCommandScopedFlagHelp } from '../discovery/command-scoped-flag-help'
import { FLAG_HELP_TEXT } from '../discovery/flag-help-text'

describe('orca bot chats set-parent CLI handler', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.ORCA_AGENT_SESSION_ID
  })

  function callHandler(
    flags: Map<string, string | boolean>,
    call = vi.fn().mockResolvedValue({
      result: { bot: 'Planner', chatId: 'child-1', parentChatId: 'parent-1' }
    })
  ) {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HandlerContext test stub covering only fields read by bot chats set-parent
    const ctx = {
      flags,
      client: { call },
      json: false,
      cwd: '/tmp'
    } as unknown as HandlerContext
    return { run: () => BOT_HANDLERS['bot chats set-parent']!(ctx), call, log }
  }

  it('registers bot chats set-parent in BOT_HANDLER_GROUPS and scopes --parent help away from task commands', () => {
    const botGroup = BOT_HANDLER_GROUPS.find((g) => g.name === 'bot')
    expect(botGroup?.keys).toContain('bot chats set-parent')
    expect(formatCommandScopedFlagHelp('bot chats set-parent', 'parent')).toContain(
      '<parent-chat-id|self|none>'
    )
    expect(formatCommandScopedFlagHelp('orchestration send', 'parent')).toContain('<chatId|self>')
    expect(formatCommandScopedFlagHelp('orchestration send', 'parent')).toContain(
      'Not with --on or --on-client.'
    )
    expect(FLAG_HELP_TEXT.parent).toBeUndefined()
    expect(formatCommandScopedFlagHelp('orchestration task-create', 'parent')).toBeUndefined()
    expect(formatCommandScopedFlagHelp('orchestration worker-start', 'parent')).toBeUndefined()
  })

  it('sends bots.chats.setParent with explicit parent chat id', async () => {
    const { run, call } = callHandler(
      new Map<string, string | boolean>([
        ['chat', 'chat:child-1'],
        ['parent', 'chat:parent-1'],
        ['bot', 'Planner']
      ])
    )
    await run()
    expect(call).toHaveBeenCalledWith('bots.chats.setParent', {
      bot: 'Planner',
      chatId: 'chat:child-1',
      parentChatId: 'chat:parent-1'
    })
  })

  it('sends parentChatId: null for --parent none', async () => {
    const call = vi.fn().mockResolvedValue({
      result: { bot: 'Planner', chatId: 'child-1', parentChatId: null }
    })
    const { run } = callHandler(
      new Map<string, string | boolean>([
        ['chat', 'child-1'],
        ['parent', 'none']
      ]),
      call
    )
    await run()
    expect(call).toHaveBeenCalledWith('bots.chats.setParent', {
      chatId: 'child-1',
      parentChatId: null
    })
  })

  it('resolves --parent self from ORCA_AGENT_SESSION_ID', async () => {
    process.env.ORCA_AGENT_SESSION_ID = '00000000-0000-4000-8000-000000000002'
    const { run, call } = callHandler(
      new Map<string, string | boolean>([
        ['chat', 'child-1'],
        ['parent', 'self']
      ])
    )
    await run()
    expect(call).toHaveBeenCalledWith('bots.chats.setParent', {
      callerSessionId: '00000000-0000-4000-8000-000000000002',
      chatId: 'child-1',
      parentChatId: '00000000-0000-4000-8000-000000000002'
    })
  })

  it('rejects missing --parent or --parent self outside a session', async () => {
    const missing = callHandler(new Map<string, string | boolean>([['chat', 'child-1']]))
    await expect(missing.run()).rejects.toThrow(/Missing --parent/i)

    const noSelf = callHandler(
      new Map<string, string | boolean>([
        ['chat', 'child-1'],
        ['parent', 'self']
      ])
    )
    await expect(noSelf.run()).rejects.toThrow(/--parent self/i)
  })
})
