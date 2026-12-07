import { describe, expect, it } from 'vitest'
import { describeQuoteStrippedJsonFlag } from './quote-stripped-json-flag'

describe('describeQuoteStrippedJsonFlag', () => {
  it('points Windows PowerShell 5.1 at an escaped quote or --%, not a variable or cmd.exe', () => {
    expect(describeQuoteStrippedJsonFlag('options', '[yes,no]')).toBe(
      `--options is not valid JSON: its quotes are missing.
If you ran this from Windows PowerShell 5.1, it strips inner quotes from a literal and from a variable when it builds a native command line. cmd.exe strips those quotes too.
From PowerShell 5.1, escape each inner quote as \\" when the JSON has no spaces: orca ... --options '{\\"a\\":1}'. When the value contains spaces, stop parsing with --%: orca ... --% --options "{\\"a\\": \\"x y\\"}".
PowerShell 7.3+ and Git Bash keep a single-quoted JSON value. Do not use \\" there; PowerShell 7.3+ would keep the backslash.`
    )
  })

  it('does not repeat a stripped payload', () => {
    const message = describeQuoteStrippedJsonFlag('payload', '[session-token-should-not-leak]')
    expect(message).toContain('--payload')
    expect(message).not.toContain('session-token-should-not-leak')
  })

  it('stays quiet when the quotes are still present', () => {
    expect(describeQuoteStrippedJsonFlag('options', '["yes","no"]')).toBeNull()
  })
})
