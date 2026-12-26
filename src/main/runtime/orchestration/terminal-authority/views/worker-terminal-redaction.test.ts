import { describe, expect, it } from 'vitest'
import { readWorkerStartScreen } from '../../workers/turn-stops/awaiting-worker-start-report'
import { redactWorkerTerminalLines, redactWorkerTerminalView } from './worker-terminal-redaction'

describe('Copilot worker startup screens', () => {
  const screen = (tail: string[], wrapped = false) =>
    readWorkerStartScreen(
      {
        readTerminal: async (handle) => ({
          handle,
          status: 'running',
          tail,
          truncated: false,
          nextCursor: null,
          tailRows: tail.map((_, i) => ({ wrapped: wrapped && i === 1, trailingSpaces: 0 }))
        })
      },
      'term_worker',
      true
    )

  const echo = ["copilot --secret-env-vars PRIVATE '--cont", "ext' 'long_context'"]
  it('hides the wrapped launch while retaining a provider error about the option', async () => {
    const error = "unknown option '--context'"
    expect((await screen([...echo, error], true))?.trim()).toBe(error)
  })

  it('withholds the screen if only joining unmarked rows reveals the launch', async () => {
    expect(await screen(echo)).toBeUndefined()
    expect(await screen(['copilot PRIVATE --cont', 'ext default', 'Error'])).toBeUndefined()
  })
})

describe('worker terminal capability masking', () => {
  it('does not infer wrapping between independent completed stream lines', () => {
    const lines = [`dcap_${'s'.repeat(5)}`, 's'.repeat(19)]
    expect(redactWorkerTerminalLines(lines)).toEqual({ lines, warnings: [] })
  })

  it.each([
    [`dcap_${'s'.repeat(5)}`, 's'.repeat(19)],
    ['d', 'c', 'a', 'p', '_', ...Array(24).fill('s')],
    ['dc', `ap_${'s'.repeat(7)}`, 's'.repeat(17)]
  ])(
    'masks recoverable fragments while preserving rows and following diagnostics (%j)',
    (...rows: string[]) => {
      const lines = [...rows, 'OK', 'Safe diagnostic']
      const result = redactWorkerTerminalLines(
        lines,
        lines.map((_line, index) => ({
          wrapped: index > 0 && index < rows.length,
          trailingSpaces: 0
        }))
      )
      expect(result.lines).toHaveLength(lines.length)
      expect(result.lines.join('')).not.toContain(`dcap_${'s'.repeat(24)}`)
      expect(result.lines).toContain('[dispatch capability redacted]')
      expect(result.lines.slice(-2)).toEqual(['OK', 'Safe diagnostic'])
      expect(result.warnings).toHaveLength(1)
    }
  )

  it('maps multiple complete values back to their physical rows', () => {
    const secret = 'dcap_abcdefghijklmnopqrstuvwx'
    const lines = [
      `before ${secret} middle dc`,
      'ap_abcdefghijklmnopqrstuvwx after',
      'PermissionDenied'
    ]
    expect(
      redactWorkerTerminalLines(lines, [
        { wrapped: false, trailingSpaces: 0 },
        { wrapped: true, trailingSpaces: 0 },
        { wrapped: false, trailingSpaces: 0 }
      ]).lines
    ).toEqual([
      'before [dispatch capability redacted] middle [dispatch capability redacted]',
      ' after',
      'PermissionDenied'
    ])
  })

  it('removes the full suffix of a complete value spanning the retained row bound', () => {
    const lines = ['dcap_', ...Array.from({ length: 1998 }, () => 's'), 'PermissionDenied']
    const rows = lines.map((_line, index) => ({
      wrapped: index > 0 && index < 1999,
      trailingSpaces: 0
    }))
    const result = redactWorkerTerminalLines(lines, rows)
    expect(result.lines).toEqual([
      '[dispatch capability redacted]',
      ...Array.from({ length: 1998 }, () => ''),
      'PermissionDenied'
    ])
  })

  it.each([-1, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'falls back to complete lines for invalid padding (%s)',
    (trailingSpaces) => {
      const tail = ['dcap_sssss', 'PermissionDenied', 'dcap_abcdefghijklmnopqrstuvwx']
      const result = redactWorkerTerminalView({
        tail,
        source: 'screen',
        tailRows: tail.map((_line, index) => ({ wrapped: index > 0, trailingSpaces }))
      })
      expect(result.tail).toEqual([
        'dcap_sssss',
        'PermissionDenied',
        '[dispatch capability redacted]'
      ])
      expect(result.warnings).toContain(
        'Terminal wrap information was unavailable; capability masking used complete lines.'
      )
    }
  )
})
