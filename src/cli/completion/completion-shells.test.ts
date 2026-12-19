import { describe, expect, it } from 'vitest'
import { renderCompletionScript } from './completion-shells'

// The command name is pasted into every script unquoted, so it must stay a bare word.
describe('renderCompletionScript', () => {
  it.each(['orca', 'orca-ide', 'orca.exe', 'orca_dev2'])('accepts %s', (name) => {
    expect(renderCompletionScript('bash', name)).toContain(` ${name}\n`)
  })

  it.each(['', 'orca;id', 'orca $(id)', '/usr/bin/orca', "orca'"])('rejects %j', (name) => {
    expect(() => renderCompletionScript('zsh', name)).toThrow('Invalid completion command name')
  })

  // On Linux, the `orca` on PATH may be GNOME's screen reader, so Tab must not start it.
  it.each(['bash', 'zsh', 'fish'] as const)('%s runs orca only from ORCA_CLI_BIN_DIR', (shell) => {
    const script = renderCompletionScript(shell, 'orca-ide')
    const calls = [...script.matchAll(/command (\S+) __complete/g)].map((m) => m[1])
    const targets = [...script.matchAll(/(?:\bcli=|set (?:-l )?cli )(\S+)/g)].map((m) =>
      m[1].replaceAll('"', '')
    )
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((call) => call.replaceAll('"', '') === '$cli')).toBe(true)
    expect(new Set(targets)).toEqual(new Set(['orca-ide', '$ORCA_CLI_BIN_DIR/orca']))
  })

  // Users register aliases with these names in their startup files, as the docs show.
  it('keeps the names that alias registration uses', () => {
    expect(renderCompletionScript('bash', 'orca-ide')).toContain('_orca_ide_completion() {')
    expect(renderCompletionScript('powershell', 'orca')).toContain(
      '[scriptblock]$__orca_completer = {'
    )
  })

  it('powershell does not complete orca for another command name', () => {
    expect(renderCompletionScript('powershell', 'orca-ide')).not.toMatch(/'orca(\.cmd|\.exe)?'/)
  })

  // cmd.exe would parse the words being typed again.
  it('powershell never passes the typed words to a batch file', () => {
    expect(renderCompletionScript('powershell', 'orca')).toContain(
      "Where-Object { $_.Source -notmatch '\\.(cmd|bat)$' }"
    )
  })

  it('fish completes only the process the cursor is in', () => {
    const tokenCalls = renderCompletionScript('fish', 'orca').match(
      /commandline --[^);]*?--cut-at-cursor/g
    )
    expect(tokenCalls?.filter((call) => !call.includes('--current-token'))).toEqual([
      'commandline --current-process --tokens-expanded --cut-at-cursor',
      'commandline --current-process --tokenize --cut-at-cursor'
    ])
  })
})
