import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import { BOT_ITEM_COMMAND_SPECS } from '../specs/bot-items'
import { BOT_HANDLER_GROUPS } from './bot-handler-groups'
import { BOT_ITEM_HANDLERS } from './bot-items'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import type { HandlerContext } from '../dispatch/dispatch'

const COMMAND_PATHS = BOT_ITEM_COMMAND_SPECS.map((spec) => spec.path)

describe('orca bot item answer CLI', () => {
  it('parses flags including repeated --reply, --text-file, --idempotency-key, --environment, --pairing-code, and --json', () => {
    const parsed = parseArgs(
      [
        'bot',
        'item',
        'answer',
        '42',
        '--bot',
        'OpsBot',
        '--question-event',
        'e17',
        '--reply',
        'Option A',
        '--reply',
        'Option B',
        '--text',
        'Use canary first',
        '--idempotency-key',
        'req-42',
        '--environment',
        'prod-mac',
        '--json'
      ],
      COMMAND_PATHS,
      BOT_ITEM_COMMAND_SPECS
    )

    expect(parsed.commandPath).toEqual(['bot', 'item', 'answer', '42'])
    expect(parsed.flags.get('bot')).toBe('OpsBot')
    expect(parsed.flags.get('question-event')).toBe('e17')
    expect(parsed.flags.get('text')).toBe('Use canary first')
    expect(parsed.flags.get('idempotency-key')).toBe('req-42')
    expect(parsed.flags.get('environment')).toBe('prod-mac')
    expect(parsed.flags.get('json')).toBe(true)

    const group = BOT_HANDLER_GROUPS.find((entry) => entry.name === 'bot-items')
    expect(group?.keys).toContain('bot item answer')
  })

  it('executes cleanly from a plain process without an active Orca terminal and maps --json status to in_progress', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-answer-cli-'))
    const notesPath = join(dir, 'reply.txt')
    writeFileSync(notesPath, 'Ship after canary checks pass.\n', 'utf8')
    const logged: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((msg) => logged.push(String(msg)))
    const sent: { method: string; params: unknown }[] = []

    const prevSession = process.env.ORCA_AGENT_SESSION_ID
    const prevTerminal = process.env.ORCA_TERMINAL_HANDLE
    delete process.env.ORCA_AGENT_SESSION_ID
    delete process.env.ORCA_TERMINAL_HANDLE

    try {
      const parsed = parseArgs(
        [
          'bot',
          'item',
          'answer',
          '7',
          '--bot',
          'opsbot',
          '--question-event',
          'e12',
          '--reply',
          'Deploy now',
          '--text-file',
          notesPath,
          '--idempotency-key',
          'idem-7',
          '--json'
        ],
        COMMAND_PATHS,
        BOT_ITEM_COMMAND_SPECS
      )
      parsed.flags.set('id', '7')

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI handler reads only cwd, json, flags and client.call.
      const ctx = {
        cwd: dir,
        json: true,
        flags: parsed.flags,
        client: {
          call: async (method: string, params: unknown) => {
            sent.push({ method, params })
            if (method === 'bots.list') {
              return {
                ok: true,
                result: {
                  bots: [{ id: 'bot-ops-id', name: 'OpsBot', agent: 'claude', paused: false }],
                  threadReplies: true
                }
              }
            }
            return {
              ok: true,
              result: {
                item: {
                  uid: 'item-uid-7',
                  number: 7,
                  title: 'Release v2.1',
                  status: 'working',
                  owner: { botId: 'bot-ops-id', name: 'OpsBot' },
                  chat: { id: 'chat-1', kind: 'home', title: null },
                  links: []
                },
                eventId: 'e13',
                replayed: false
              }
            }
          }
        }
      } as unknown as HandlerContext

      await BOT_ITEM_HANDLERS['bot item answer']!(ctx)

      expect(sent).toEqual([
        { method: 'bots.list', params: undefined },
        {
          method: 'bots.items.owner.answer',
          params: {
            botId: 'bot-ops-id',
            item: '7',
            questionEventId: 'e12',
            replies: ['Deploy now'],
            text: 'Ship after canary checks pass.\n',
            idempotencyKey: 'idem-7'
          }
        }
      ])
      expect(JSON.parse(logged[0]!)).toMatchObject({
        ok: true,
        result: {
          item: { number: 7, status: 'in_progress' },
          eventId: 'e13',
          replayed: false
        }
      })
    } finally {
      if (prevSession !== undefined) {
        process.env.ORCA_AGENT_SESSION_ID = prevSession
      }
      if (prevTerminal !== undefined) {
        process.env.ORCA_TERMINAL_HANDLE = prevTerminal
      }
      logSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sends no caller evidence from a plain process, but forwards agent/terminal evidence so the host can refuse forged answers', () => {
    const plain = new OrchestrationRequestEvidence({})
    expect(
      plain.envelopeFor('bots.items.owner.answer', {
        remote: false,
        mutation: false,
        requestId: undefined
      })
    ).toEqual({})
    expect(
      plain.envelopeFor('bots.items.owner.answer', {
        remote: true,
        mutation: false,
        requestId: undefined
      })
    ).toEqual({})

    const inAgentTerminal = new OrchestrationRequestEvidence({
      ORCA_AGENT_SESSION_ID: 'eae99fff-0cb1-49a9-877d-b90ceb29375a',
      ORCA_TERMINAL_HANDLE: 'term_123'
    })
    expect(
      inAgentTerminal.envelopeFor('bots.items.owner.answer', {
        remote: false,
        mutation: false,
        requestId: undefined
      })
    ).toEqual({
      orchestrationCompatibilityEvidence: {
        agentSessionId: 'eae99fff-0cb1-49a9-877d-b90ceb29375a',
        terminalHandle: 'term_123'
      }
    })
    expect(
      inAgentTerminal.envelopeFor('bots.items.owner.answer', {
        remote: true,
        mutation: false,
        requestId: undefined
      })
    ).toEqual({
      orchestrationCompatibilityEvidence: {
        agentSessionId: 'eae99fff-0cb1-49a9-877d-b90ceb29375a',
        terminalHandle: 'term_123'
      }
    })
  })
})
