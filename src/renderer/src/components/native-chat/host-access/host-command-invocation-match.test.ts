import { describe, expect, it } from 'vitest'
import type { TerminalProcessInspection } from '../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import {
  commandLineMatchesExpectedInvocation,
  inspectionShowsSameRunningCommand,
  parseExpectedCommandInvocation
} from './host-command-invocation-match'

function runningInspection(
  foregroundProcess: string,
  foregroundCommandLines?: readonly string[]
): TerminalProcessInspection {
  return {
    foregroundProcess,
    hasChildProcesses: true,
    childProcessEvidence: 'children',
    ...(foregroundCommandLines ? { foregroundCommandLines } : {})
  }
}

describe('parseExpectedCommandInvocation', () => {
  it('parses POSIX, override, and PowerShell lookup invocations with distinguishing args', () => {
    expect(parseExpectedCommandInvocation('codex login')).toEqual({
      program: 'codex',
      args: ['login']
    })
    expect(
      parseExpectedCommandInvocation("command env '/opt/my tools/codex' login --device-auth")
    ).toEqual({
      program: 'codex',
      args: ['login', '--device-auth']
    })
    expect(
      parseExpectedCommandInvocation(
        "& ($(if ($c = Get-Command 'codex' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1) { $c } else { Get-Command 'codex' -CommandType ExternalScript -ErrorAction Stop | Select-Object -First 1 })).Source login"
      )
    ).toEqual({ program: 'codex', args: ['login'] })
  })

  it('returns null for bare 0-arg commands, shell wrappers, pipelines, and unbalanced quotes', () => {
    expect(parseExpectedCommandInvocation('gemini')).toBeNull()
    expect(parseExpectedCommandInvocation("sh -c 'exec claude auth login'")).toBeNull()
    expect(
      parseExpectedCommandInvocation('curl -fsSL https://chatgpt.com/codex/install.sh | sh')
    ).toBeNull()
    expect(parseExpectedCommandInvocation('codex login && echo done')).toBeNull()
    expect(parseExpectedCommandInvocation('codex "login')).toBeNull()
  })
})

describe('inspectionShowsSameRunningCommand', () => {
  it('matches active login invocations across native, wrapper, interpreter, and Windows shapes', () => {
    const codexLogin = parseExpectedCommandInvocation('codex login')
    expect(
      inspectionShowsSameRunningCommand(
        runningInspection('codex', ['/opt/homebrew/bin/codex login']),
        codexLogin
      )
    ).toBe(true)
    expect(
      inspectionShowsSameRunningCommand(
        runningInspection('codex', [
          '/usr/lib/openai-codex/bin/codex -c check_for_update_on_startup=false login'
        ]),
        codexLogin
      )
    ).toBe(true)
    expect(
      inspectionShowsSameRunningCommand(
        runningInspection('codex', [
          '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js" login'
        ]),
        codexLogin
      )
    ).toBe(true)
    expect(
      inspectionShowsSameRunningCommand(
        runningInspection('codex', ['/Users/My Apps/codex login']),
        codexLogin
      )
    ).toBe(true)
    expect(
      inspectionShowsSameRunningCommand(
        runningInspection('claude', [
          'node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js auth login'
        ]),
        parseExpectedCommandInvocation('claude auth login')
      )
    ).toBe(true)
  })

  it('rejects unrelated invocations of the same executable and hosts without command-line evidence', () => {
    const codexLogin = parseExpectedCommandInvocation('codex login')!
    for (const unrelated of [
      '/opt/homebrew/bin/codex',
      '/usr/lib/openai-codex/bin/codex -c check_for_update_on_startup=false',
      'codex exec "fix login"',
      'codex --prompt login',
      'codex --prompt=foo login',
      'codex -m gpt-5 login',
      'codex --profile work login',
      'codex --cd /other login',
      'codex -- login',
      'codex login --device-auth',
      'codex login status',
      'sh -c "codex login"',
      '/usr/bin/git diff packages/codex login',
      '/bin/cat ./codex login',
      'node /tmp/codex.js login',
      '"C:\\Program Files\\Codex\\codex.exe"'
    ]) {
      expect(commandLineMatchesExpectedInvocation(unrelated, codexLogin)).toBe(false)
      expect(
        inspectionShowsSameRunningCommand(runningInspection('codex', [unrelated]), codexLogin)
      ).toBe(false)
    }
    expect(
      commandLineMatchesExpectedInvocation(
        'claude --model sonnet auth login',
        parseExpectedCommandInvocation('claude auth login')!
      )
    ).toBe(false)

    // Legacy or query-denied hosts that omit foregroundCommandLines must fail closed.
    expect(inspectionShowsSameRunningCommand(runningInspection('codex'), codexLogin)).toBe(false)
    expect(inspectionShowsSameRunningCommand(runningInspection('codex', []), codexLogin)).toBe(
      false
    )
  })
})
