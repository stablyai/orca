import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { terminalWorkerTargetOfRef } from '../../shared/bots/bot-item-terminal-ref'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_ITEM_HANDLERS } from './bot-items'

describe('bot item link CLI file preservation', () => {
  it('marks an existing bare file matching a terminal handle shape as file: while leaving non-existent handles raw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-link-cli-'))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const sent: { method: string; params: unknown }[] = []
    try {
      writeFileSync(join(dir, 'term_notes'), 'hello')
      const handler = BOT_ITEM_HANDLERS['bot item link']!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI handler reads only cwd, json, flags and client.call.
      const cliContext = {
        cwd: dir,
        json: true,
        flags: new Map<string, string | boolean>([
          ['id', '1'],
          [
            'ref',
            ['/tmp/report.md', 'term_notes.md', 'term_notes', 'term_9f3c'].join(
              REPEATED_FLAG_SEPARATOR
            )
          ]
        ]),
        client: {
          call: async (method: string, params: unknown) => {
            sent.push({ method, params })
            return { ok: true, result: { item: { number: 1 }, eventId: null } }
          }
        }
      } as unknown as HandlerContext

      await handler(cliContext)

      expect(sent).toEqual([
        {
          method: 'bots.items.link',
          params: expect.objectContaining({
            item: '1',
            refs: ['/tmp/report.md', 'term_notes.md', 'file:term_notes', 'term_9f3c']
          })
        }
      ])
    } finally {
      logSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

it('never treats a session address as a possible terminal-shaped file', () => {
  expect(
    terminalWorkerTargetOfRef('orca_session_id:550e8400-e29b-41d4-a716-446655440000')
  ).toBeNull()
})
