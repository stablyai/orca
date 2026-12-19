import { describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_GOOGLE_SETUP_COMMAND_SPECS } from '../specs/bot-google-setup'
import { BOT_GOOGLE_SETUP_HANDLERS, formatGoogleSetupRun } from './bot-google-setup'

describe('orca bot google-setup set --account', () => {
  it('refuses an empty --account instead of dropping it and saving the other fields', () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags before it fails.
    const context = {
      flags: new Map<string, string | boolean>([
        ['account', ''],
        ['kind', 'personal']
      ]),
      client: { call },
      json: true,
      cwd: process.cwd()
    } as unknown as HandlerContext

    expect(() => BOT_GOOGLE_SETUP_HANDLERS['bot google-setup set']!(context)).toThrow(
      'Missing value for --account'
    )
    expect(call).not.toHaveBeenCalled()
  })
})

describe('orca bot google-setup show', () => {
  it('says where the path card is while no path is picked', () => {
    const run: GoogleSetupRun = {
      id: 'run-1',
      botId: 'bot-1',
      state: 'running',
      mode: 'unchosen',
      steps: {},
      answers: {},
      startedAt: 1,
      updatedAt: 1,
      revision: 1
    }
    expect(formatGoogleSetupRun({ run })).toContain(
      "Waiting on your owner: pick a path on the Google setup card in the Home Chat where the setup's cards are."
    )
    expect(formatGoogleSetupRun({ run: { ...run, mode: 'guide-here' } })).toContain('pick a path')
    expect(formatGoogleSetupRun({ run: { ...run, mode: 'do-it-for-me' } })).not.toContain(
      'Waiting on your owner'
    )
    const onAccount: GoogleSetupRun['steps'] = { account: { status: 'active', at: 2 } }
    expect(formatGoogleSetupRun({ run: { ...run, steps: onAccount } })).not.toContain('pick a path')
  })

  it('asks for no path once the owner imported a setup file', () => {
    const imported: GoogleSetupRun = {
      id: 'run-1',
      botId: 'bot-1',
      state: 'running',
      mode: 'unchosen',
      steps: {
        account: { status: 'skipped', at: 1 },
        project: { status: 'skipped', at: 1 },
        apis: { status: 'skipped', at: 1 },
        branding: { status: 'skipped', at: 1 },
        links: { status: 'skipped', at: 1 },
        publish: { status: 'skipped', at: 1 },
        client: { status: 'skipped', at: 1 },
        connect: { status: 'done', by: 'user', at: 2 }
      },
      answers: { path: { values: ['import'], at: 1 } },
      startedAt: 1,
      updatedAt: 2,
      revision: 2
    }
    expect(formatGoogleSetupRun({ run: imported })).not.toContain('pick a path')
  })

  it('accepts --bot and passes botId to bots.googleSetup.read', async () => {
    const showSpec = BOT_GOOGLE_SETUP_COMMAND_SPECS.find(
      (spec) => spec.path.join(' ') === 'bot google-setup show'
    )
    expect(showSpec?.allowedFlags).toContain('bot')
    expect(showSpec?.usage).toContain('[--bot <id>]')

    const call = vi.fn().mockResolvedValue({ result: { run: null } })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
      const withBot = {
        flags: new Map<string, string | boolean>([['bot', 'bot-42']]),
        client: { call },
        json: true,
        cwd: process.cwd()
      } as unknown as HandlerContext
      await BOT_GOOGLE_SETUP_HANDLERS['bot google-setup show']!(withBot)
      expect(call).toHaveBeenCalledWith('bots.googleSetup.read', { botId: 'bot-42' })

      call.mockClear()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler fails before calling client.call.
      const withoutBot = {
        flags: new Map<string, string | boolean>(),
        client: { call },
        json: true,
        cwd: process.cwd()
      } as unknown as HandlerContext
      await expect(BOT_GOOGLE_SETUP_HANDLERS['bot google-setup show']!(withoutBot)).rejects.toThrow(
        "Run this from a bot's chat, or name the bot with --bot."
      )
      expect(call).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })
})
