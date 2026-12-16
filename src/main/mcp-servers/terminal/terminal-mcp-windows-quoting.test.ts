import { describe, expect, it } from 'vitest'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  withArgsAfterAgentExecutable
} from '../../../shared/agent-launch/startup/agent-executable-args'
import {
  clearEnvCommand,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

const splice = (
  command: string,
  shell: AgentStartupShell,
  names: readonly string[],
  args: readonly string[]
): string | null =>
  withArgsAfterAgentExecutable(
    command,
    shell,
    (tokens, s) =>
      findAgentExecutableIndex(tokens, s, (token) => isAgentExecutableToken(token, names)),
    args.map((arg) => ` ${quoteStartupArg(arg, shell)}`).join('')
  )

describe('Windows startup shell quoting and tokenization', () => {
  it('round-trips PowerShell multiline prompts without marking them divergent', () => {
    const prompt = 'Fix `foo` with $var and $(expr) and "quotes"\r\nSecond line'
    const command = `claude ${quoteStartupArg(prompt, 'powershell')}`
    const parsed = tokenizeStartupCommand(command, 'powershell')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.tokens).toEqual(['claude', prompt])
    expect(parsed.spans.every((span) => !span.divergesFromShell)).toBe(true)
    expect(splice(command, 'powershell', ['claude'], ['--mcp-config=C:\\cfg.json'])).toBe(
      `claude '--mcp-config=C:\\cfg.json' ${quoteStartupArg(prompt, 'powershell')}`
    )
  })

  it('quotes cmd.exe arguments without injecting literal carets inside double quotes', () => {
    const cases = [
      ['C:\\Program Files (x86)\\tool.exe', '"C:\\Program Files (x86)\\tool.exe"'],
      ['https://example.test/mcp?a=1&b=2', '"https://example.test/mcp?a=1&b=2"'],
      ['a|b<c>d^e', '"a|b<c>d^e"'],
      ['say "hi" & bye', '"say ""hi"" & bye"'],
      ['C:\\dir\\', '"C:\\dir\\\\"'],
      ['%PATH%', '^%"PATH"^%'],
      ['100% ok', '"100"^%" ok"']
    ] as const
    for (const [input, expectedQuoted] of cases) {
      const quoted = quoteStartupArg(input, 'cmd')
      expect(quoted).toBe(expectedQuoted)
      const parsed = tokenizeStartupCommand(`claude ${quoted}`, 'cmd')
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) {
        continue
      }
      expect(parsed.tokens).toEqual(['claude', input])
      expect(parsed.spans.every((span) => !span.divergesFromShell)).toBe(true)
    }
  })

  it('still rejects divergent cmd.exe odd-backslash quote escapes', () => {
    const parsed = tokenizeStartupCommand('claude "a\\" foo', 'cmd')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.spans.some((span) => span.divergesFromShell)).toBe(true)
    }
    expect(splice('claude "a\\" foo', 'cmd', ['claude'], ['--mcp-config=x'])).toBeNull()
    expect(splice('claude "a\\" & calc"', 'cmd', ['claude'], ['--mcp-config=x'])).toBeNull()
  })
})

describe('subfolder resume prefixes and draft cleanup suffixes', () => {
  it('splices after the agent executable across POSIX, PowerShell, and cmd subfolder resumes', () => {
    expect(
      splice(
        "cd '/repo/sub && dir' && claude --resume abc",
        'posix',
        ['claude'],
        ['--mcp-config=/f.json']
      )
    ).toBe("cd '/repo/sub && dir' && claude '--mcp-config=/f.json' --resume abc")

    expect(
      splice(
        "cd '/repo/sub' && CODEX_HOME='/home' env -u FOO codex resume abc",
        'posix',
        ['codex'],
        ['-c', "mcp_servers.a.url='https://a.test'"]
      )
    ).toBe(
      `cd '/repo/sub' && CODEX_HOME='/home' env -u FOO codex '-c' 'mcp_servers.a.url='"'"'https://a.test'"'" resume abc`
    )

    expect(
      splice(
        "Set-Location -LiteralPath 'C:\\repo\\sub; 1'; & 'claude' --resume abc",
        'powershell',
        ['claude'],
        ['--mcp-config=C:\\f.json']
      )
    ).toBe(
      "Set-Location -LiteralPath 'C:\\repo\\sub; 1'; & 'claude' '--mcp-config=C:\\f.json' --resume abc"
    )

    expect(
      splice(
        'cd /d "C:\\Program Files (x86)\\sub" && claude --resume abc',
        'cmd',
        ['claude'],
        ['--mcp-config=C:\\f.json']
      )
    ).toBe('cd /d "C:\\Program Files (x86)\\sub" && claude "--mcp-config=C:\\f.json" --resume abc')
  })

  it('splices into Pi draft launches with trailing clear-env cleanup suffixes', () => {
    const posixDraft = `pi; ${clearEnvCommand('ORCA_PI_DRAFT', 'posix')}`
    expect(splice(posixDraft, 'posix', ['pi'], ['--extension', '/mnt/c/orca-pi.ts'])).toBe(
      `pi '--extension' '/mnt/c/orca-pi.ts'; ${clearEnvCommand('ORCA_PI_DRAFT', 'posix')}`
    )

    const psDraft = `pi; ${clearEnvCommand('ORCA_PI_DRAFT', 'powershell')}`
    expect(splice(psDraft, 'powershell', ['pi'], ['--extension', 'C:\\orca-pi.ts'])).toBe(
      `pi '--extension' 'C:\\orca-pi.ts'; ${clearEnvCommand('ORCA_PI_DRAFT', 'powershell')}`
    )

    const cmdDraft = `pi & ${clearEnvCommand('ORCA_PI_DRAFT', 'cmd')}`
    expect(splice(cmdDraft, 'cmd', ['pi'], ['--extension', 'C:\\orca-pi.ts'])).toBe(
      `pi "--extension" "C:\\orca-pi.ts" & ${clearEnvCommand('ORCA_PI_DRAFT', 'cmd')}`
    )
  })

  it('refuses arbitrary compound commands and unknown wrappers', () => {
    expect(splice('echo hi && claude', 'posix', ['claude'], ['--mcp-config=/f'])).toBeNull()
    expect(splice('claude && echo hi', 'posix', ['claude'], ['--mcp-config=/f'])).toBeNull()
    expect(splice('cd $(evil) && claude', 'posix', ['claude'], ['--mcp-config=/f'])).toBeNull()
    expect(splice('mise exec -- claude', 'posix', ['claude'], ['--mcp-config=/f'])).toBeNull()
  })
})
