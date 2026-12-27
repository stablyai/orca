import { describe, expect, it } from 'vitest'
import { readWorkerStartScreen } from '../../workers/turn-stops/awaiting-worker-start-report'
import { redactWorkerTerminalLines, redactWorkerTerminalView } from './worker-terminal-redaction'

describe('Copilot worker startup screens', () => {
  const screen = (tail: string[], wrappedRow?: number) =>
    readWorkerStartScreen(
      {
        readTerminal: async (handle) => ({
          handle,
          status: 'running',
          tail,
          truncated: false,
          nextCursor: null,
          tailRows: tail.map((_, i) => ({ wrapped: i === wrappedRow, trailingSpaces: 0 }))
        })
      },
      'term_worker',
      true
    )

  const echo = ["copilot --secret-env-vars PRIVATE '--cont", "ext' 'long_context'"]
  it.each([
    'zsh: no such file or directory: /opt/homebrew/bin/copilot',
    'bash: /opt/homebrew/bin/copilot: No such file or directory',
    "'copilot' is not recognized as an internal or external command,\noperable program or batch file.",
    "copilot : The term 'copilot' is not recognized as the name of a cmdlet, function, script file, or operable program. Check the spelling of the name.",
    [
      'Error: No authentication information found.',
      'Copilot can be authenticated with GitHub using a token.',
      'Choose a sign-in method:',
      "• Start 'copilot' and run the '/login' command",
      '• Set the COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable',
      "• Run 'gh auth login' to sign in"
    ].join('\n')
  ])('distinguishes executable mentions from echoed arguments: %s', async (message) => {
    const rows = message.split('\n')
    expect.soft(await screen(rows)).toBe(message)
    expect(await screen([...echo, ...rows], 1)).toBe(message)
  })

  it.each([
    'zsh: command not found: copilot',
    'bash: copilot: command not found',
    'Error: No authentication information found.',
    'Your token has expired. Please sign in again.',
    'Do you trust the files in this folder?',
    "copilot: unknown option '--context'",
    "error: option '--model x' cannot be used with option '--context'",
    'Sign in with /login to use Copilot\nLater: copilot --continue'
  ])('keeps the diagnostic after a launch echo: %s', async (message) => {
    const rows = [...echo, ...message.split('\n')]
    expect((await screen(rows, 1))?.trim()).toBe(message)
    expect((await screen(rows))?.trim()).toBe(message)
  })

  it.each([
    "copilot : The term 'copilot' is not recognized as the name of a cmdlet.",
    "error: option '--context <tier>' argument 'long_context' is invalid. Allowed choices are default.",
    'Error: model gpt-5-mini does not support --context long_context',
    'error: --context long_context requires Copilot Pro+',
    'error: --context long_context is not supported by gpt-5-mini'
  ])('retains standalone and wrapped launch diagnostics: %s', async (message) => {
    expect(await screen([message])).toBe(message)
    expect(await screen([...echo, message.slice(0, 15), message.slice(15)], 3)).toBe(message)
  })

  it('withholds unmarked operands beyond the terminator even after a complete tier', async () => {
    const lines = ["copilot '--context' 'default'", " '--' 'PRIVATE'", "unknown option '--context'"]
    expect((await screen(lines))?.trim()).toBe(lines[2])
    expect(await screen(["copilot '--context' 'default' '--' 'PR", "IVATE'"])).toBeUndefined()
    expect(await screen([...echo, " '", "--' 'PRIVATE'"], 1)).toBeUndefined()
    expect(await screen([...echo, "copilot 'PRIVATE' '--co"], 1)).toBeUndefined()
    expect(await screen([...echo, "/bin/copilot 'PR", 'IVATE'], 1)).toBeUndefined()
    const error = "copilot : The term 'copilot' is not recognized as the name of a cmdlet"
    expect(await screen([...lines.slice(0, 2), error, 'PRIVATE'])).toBe(error)
  })

  it('withholds a launch truncated before the context option', async () => {
    expect(await screen(["copilot '--secret-env-vars' 'PRIVATE' '--co"])).toBeUndefined()
    expect(await screen(['copil', "ot '--secret-env-vars' 'PRIVATE"])).toBeUndefined()
  })

  it('retains a context rejection without exposing a copied launch or its wrapped operands', async () => {
    const rejection = 'error: --context long_context is not supported'
    expect(await screen([rejection])).toBe(rejection)
    expect((await screen([...echo, rejection], 1))?.trim()).toBe(rejection)
    expect((await screen([...echo, rejection]))?.trim()).toBe(rejection)
    expect(
      (await screen(["error: copilot PRIVATE '--context' 'long_context'", rejection]))?.trim()
    ).toBe(rejection)
    expect((await screen([`${rejection} PRIVATE`]))?.trim()).toBeFalsy()
  })

  it('withholds saved values when only part of the command has wrap metadata', async () => {
    const output = await screen(['copilot PRIVATE', "'--cont", "ext' 'long_context'", 'Ready'], 2)
    expect(output?.trim()).toBe('Ready')
    expect(await screen(["copilot PRIVATE '--context", "' 'long_context'"])).toBeUndefined()
    expect(await screen(["copilot PRIVATE '--context' 'long_con"])).toBeUndefined()
  })

  it('hides the wrapped launch while retaining a provider error about the option', async () => {
    const error = "unknown option '--context'"
    expect((await screen([...echo, error], 1))?.trim()).toBe(error)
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
