import { expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { GOOGLE_FILES_COMMAND_SPECS } from '../specs/google-files'
import { GOOGLE_FILES_HANDLERS } from './google-files'
import { SheetsReadParams } from '../../shared/rpc-contract/google-files-params'
import type { SheetsReadView } from '../../shared/google/google-files-types'
import { quotedTab } from '../../shared/google/sheets-a1'
import type { GoogleApi } from '../../main/google/google-api-client'
import { readSheet } from '../../main/google/google-sheets'

it('keeps a tab name exact when the printed continuation is parsed and read again', async () => {
  const id = 'spreadsheet-123456789012345'
  for (const tab of ['Q4  Pipeline', "O'Brien  Notes", 'Ordinary Tab']) {
    const names = [...new Set([tab, tab.replace(/ {2,}/g, ' ')])]
    const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
    const api: GoogleApi = {
      email: 'owner@example.test',
      send: unexpected,
      bytes: unexpected,
      find: async (_service, _url, read) =>
        read({
          spreadsheetId: id,
          properties: { title: 'Report' },
          sheets: names.map((title) => ({ properties: { title } }))
        }),
      get: async (_service, url, read) => {
        const range = decodeURIComponent(new URL(url).pathname.split('/values/')[1] ?? '')
        const selected = names.find(
          (name) => range === quotedTab(name) || range.startsWith(`${quotedTab(name)}!`)
        )
        if (!selected) {
          throw new Error(`Unknown tab in request: ${range}`)
        }
        const from = Number(/!A(\d+)/.exec(range)?.[1] ?? 1)
        const values =
          selected === tab
            ? [[`Wanted first ${'x'.repeat(12_000)}`], [`Wanted second ${'y'.repeat(12_000)}`]]
            : [['Other first'], ['Other second']]
        const answer = read({
          range: `${quotedTab(selected)}!A${from}:A2`,
          values: values.slice(from - 1)
        })
        if (answer === null) {
          throw new Error('Unreadable Sheets response')
        }
        return answer
      }
    }
    const run = async (argv: string[]) => {
      const specs = GOOGLE_FILES_COMMAND_SPECS
      const parsed = normalizeCommandPositionals(
        specs,
        parseArgs(
          argv,
          specs.map((spec) => spec.path),
          specs
        )
      )
      let sent: Record<string, unknown> = {}
      const views: SheetsReadView[] = []
      const lines: string[] = []
      const log = vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler uses only the supplied context fields.
        const context = {
          flags: parsed.flags,
          json: false,
          cwd: process.cwd(),
          client: {
            call: async (method: string, params: Record<string, unknown>) => {
              expect(method).toBe('google.sheets.read')
              sent = JSON.parse(JSON.stringify(params))
              const view = await readSheet(api, SheetsReadParams.parse(sent))
              views.push(view)
              return { result: view }
            }
          }
        } as unknown as HandlerContext
        await GOOGLE_FILES_HANDLERS[parsed.commandPath.join(' ')]!(context)
      } finally {
        log.mockRestore()
      }
      return { sent, view: views[0], output: lines.join('\n') }
    }
    const first = await run(['sheets', 'read', id, '--tab', tab])
    expect(first.view?.nextRange).toBe('A2:A2')
    const continuation = first.output.split('\n').at(-1) ?? ''
    const tokens =
      continuation.replace(/^More rows: orca /, '').match(/"(?:\\.|[^"\\])*"|\S+/g) ?? []
    // These fixed names use only plain words, spaces and apostrophes inside JSON double quotes.
    const second = await run(
      tokens.map((token) => (token.startsWith('"') ? JSON.parse(token) : token))
    )
    expect(second.sent.tab).toBe(tab)
    expect(second.sent.account).toBe(api.email)
    expect(second.sent.range).toBe('A2:A2')
    expect(second.view?.values[0]?.[0]?.startsWith('Wanted second ')).toBe(true)
    expect(second.view?.nextRange).toBeUndefined()
  }
})
