import { describe, expect, it } from 'vitest'
import { createManagedCommandMatcher, removeManagedCommands } from './managed-hook-command-matching'
import { POSIX_HOOK_ASYNC_FLAG, wrapPosixHookCommand } from './posix-hook-command'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from './runtime-home-hook-command'
import { buildWindowsHookPowerShellCommand, wrapWindowsHookCommand } from './windows-hook-command'
import {
  getWindowsSystem32Path,
  wrapWindowsPowerShellEncodedCommand
} from './windows-powershell-hook-launcher'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import { buildCodexHookCommand } from '../../../codex/hooks/definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  CODEX_EVENTS
} from '../../../codex/hooks/definitions/codex-hook-definition'
import { planRealHomeCodexHookEntries } from '../../../codex/hooks/reconciliation/codex-real-home-hook-entry-plan'
import {
  getPosixManagedCommand as getCursorPosixManagedCommand,
  getWindowsManagedCommand as getCursorWindowsManagedCommand,
  isCursorManagedCommand
} from '../../../cursor/hook-script'
import { getPosixManagedCommand as getCopilotPosixManagedCommand } from '../../../copilot/copilot-managed-hook-definitions'
import { getManagedStatusLineCommand } from '../../../claude/hooks/statusline-script'
import { getJcodeManagedCommand } from '../../../jcode/hook-settings'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { quoteStartupArg } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'

describe('createManagedCommandMatcher ownership across Orca hook builders', () => {
  it('matches Codex POSIX and Windows hook commands and keeps real-home planning idempotent', () => {
    const matchesCodex = createManagedCommandMatcher('codex-hook.sh')
    const posixCommand = buildCodexHookCommand(
      '/Users/dev/.orca/agent-hooks/codex-hook.sh',
      'darwin'
    )
    const windowsBare = buildCodexHookCommand(
      'C:\\Users\\dev\\.orca\\agent-hooks\\codex-hook.cmd',
      'win32'
    )
    const windowsSpaced = buildCodexHookCommand(
      'C:\\Users\\Jane & Doe\\.orca\\agent-hooks\\codex-hook.cmd',
      'win32',
      { SystemRoot: 'C:\\Windows' }
    )

    expect(matchesCodex(posixCommand)).toBe(true)
    expect(matchesCodex(windowsBare)).toBe(true)
    expect(matchesCodex(windowsSpaced)).toBe(true)

    const installed = Object.fromEntries(
      CODEX_EVENTS.map((eventName) => [
        eventName,
        [{ hooks: [buildCodexManagedHook(posixCommand, eventName)] }]
      ])
    )
    const settled = planRealHomeCodexHookEntries({
      hooks: installed,
      sourcePath: '/Users/dev/.codex/hooks.json',
      material: { events: CODEX_EVENTS, command: posixCommand },
      isOrcaCommand: matchesCodex,
      convertOlderForms: false
    })
    expect(settled.kind).toBe('settle')
    if (settled.kind === 'settle') {
      expect(settled.changedLabels.size).toBe(0)
    }

    const duplicated = Object.fromEntries(
      CODEX_EVENTS.map((eventName) => [
        eventName,
        [
          { hooks: [buildCodexManagedHook(posixCommand, eventName)] },
          { hooks: [buildCodexManagedHook(posixCommand, eventName)] }
        ]
      ])
    )
    const pruned = planRealHomeCodexHookEntries({
      hooks: duplicated,
      sourcePath: '/Users/dev/.codex/hooks.json',
      material: { events: CODEX_EVENTS, command: posixCommand },
      isOrcaCommand: matchesCodex,
      convertOlderForms: false
    })
    expect(pruned.kind).toBe('prune')
    if (pruned.kind === 'prune') {
      for (const eventName of CODEX_EVENTS) {
        expect(pruned.hooks[eventName]).toHaveLength(1)
      }
    }
  })

  it('matches Cursor POSIX (portable sh -c quoting) and Windows (direct .cmd and UTF-8 PowerShell) hook commands', () => {
    const posixWrapped = `/bin/sh -c ${quoteStartupArg(
      getCursorPosixManagedCommand(
        '/Users/dev/.orca/agent-hooks/cursor-hook.sh',
        'beforeSubmitPrompt'
      ),
      'posix'
    )}`
    const windowsPromptDirect = getCursorWindowsManagedCommand(
      'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
      'beforeSubmitPrompt'
    )
    const legacyWindowsPs = wrapWindowsPowerShellEncodedCommand(
      `[Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; ${buildWindowsHookPowerShellCommand(
        'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
        { ORCA_CURSOR_HOOK_RESPONSE: '{"continue":true}' },
        { fallbackStdout: '{"continue":true}', includePaneGuard: false }
      )}`
    )

    expect(isCursorManagedCommand(posixWrapped)).toBe(true)
    expect(isCursorManagedCommand(windowsPromptDirect)).toBe(true)
    expect(
      isCursorManagedCommand(
        getCursorWindowsManagedCommand(
          'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
          'stop'
        )
      )
    ).toBe(true)
    expect(
      isCursorManagedCommand(
        getCursorWindowsManagedCommand(
          'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\cursor-hook.cmd',
          'beforeSubmitPrompt'
        )
      )
    ).toBe(true)
    expect(isCursorManagedCommand(legacyWindowsPs)).toBe(true)
    expect(isCursorManagedCommand(`${windowsPromptDirect} & echo user`)).toBe(false)
  })

  it('matches Copilot, Kiro, Claude, and Antigravity managed hook commands', () => {
    const matchesCopilot = createManagedCommandMatcher('copilot-hook.sh')
    expect(
      matchesCopilot(
        getCopilotPosixManagedCommand(
          '/Users/dev/.orca/agent-hooks/copilot-hook.sh',
          'SessionStart'
        )
      )
    ).toBe(true)
    expect(
      matchesCopilot(
        `${getWindowsSystem32Path('cmd.exe')} /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd SessionStart`
      )
    ).toBe(true)
    expect(
      matchesCopilot(
        wrapWindowsHookCommand('C:\\Users\\Jane Doe\\.orca\\agent-hooks\\copilot-hook.cmd', {
          ORCA_COPILOT_HOOK_EVENT: 'SessionStart'
        })
      )
    ).toBe(true)

    const matchesKiro = createManagedCommandMatcher('kiro-hook.sh')
    expect(
      matchesKiro(
        wrapPosixHookCommand(
          '/Users/dev/.orca/agent-hooks/kiro-hook.sh',
          {},
          { exitOutsideOrca: true }
        )
      )
    ).toBe(true)
    expect(
      matchesKiro(
        `if defined ORCA_PANE_KEY ${wrapWindowsHookCommand('C:\\Users\\Jane Doe\\.orca\\agent-hooks\\kiro-hook.cmd')}`
      )
    ).toBe(true)

    const matchesClaude = createManagedCommandMatcher('claude-hook.sh')
    expect(matchesClaude(wrapRuntimeHomeHookCommand('claude-hook'))).toBe(true)
    expect(
      matchesClaude(wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true }))
    ).toBe(true)
    expect(
      matchesClaude(
        wrapRuntimeHomeHookCommand('claude-hook', {
          neutralJsonWhenMissing: true,
          posixExecDrain: false
        })
      )
    ).toBe(true)
    expect(matchesClaude(wrapRuntimeHomePosixHookCommand('claude-hook'))).toBe(true)
    const claudeAsync = `${POSIX_HOOK_ASYNC_FLAG}${wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true })}`
    expect(matchesClaude(claudeAsync)).toBe(true)
    expect(matchesClaude(`${claudeAsync}; echo user`)).toBe(false)
    expect(matchesClaude(`${POSIX_HOOK_ASYNC_FLAG}echo user; ${claudeAsync}`)).toBe(false)

    const matchesAntigravity = createManagedCommandMatcher('antigravity-hook.sh')
    const agyInner = wrapPosixHookCommand(
      '/Users/dev/.orca/agent-hooks/antigravity-hook.sh',
      { ORCA_ANTIGRAVITY_EVENT: 'pre_tool_use' },
      { fallbackStdout: '{}', stdinMayStayOpen: true }
    )
    expect(
      matchesAntigravity(`/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${agyInner}`)}`)
    ).toBe(true)

    const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    const prevSystemRoot = process.env.SystemRoot
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    process.env.SystemRoot = 'C:\\Windows'
    try {
      const jcodeCmd = getJcodeManagedCommand('C:\\Users\\dev\\.orca\\agent-hooks\\jcode-hook.cmd')
      expect(createManagedCommandMatcher('jcode-hook.cmd')(jcodeCmd)).toBe(true)
      expect(createManagedCommandMatcher('jcode-hook.cmd')(`${jcodeCmd} & echo user`)).toBe(false)

      const mSt = createManagedCommandMatcher('claude-statusline.cmd')
      const stA = getManagedStatusLineCommand(
        'C:\\Users\\dev\\.orca\\agent-hooks\\claude-statusline.cmd'
      )
      const stS = getManagedStatusLineCommand(
        'C:/Users/Alice Smith/.orca/agent-hooks/claude-statusline.cmd'
      )
      expect(stA.startsWith('C:/Windows/System32/cmd.exe /d/v:off/c "(if not defined ')).toBe(true)
      expect(
        stS.includes('[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ]') &&
          !stS.startsWith('C:/Windows')
      ).toBe(true)
      expect(mSt(stA) && mSt(stS)).toBe(true)
    } finally {
      if (prevSystemRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = prevSystemRoot
      }
      if (hostPlatform) {
        Object.defineProperty(process, 'platform', hostPlatform)
      }
    }
  })

  it('rejects composite or user-modified commands referencing Orca hook scripts', () => {
    const matchesCodex = createManagedCommandMatcher('codex-hook.sh')
    const matchesCursor = createManagedCommandMatcher('cursor-hook.sh')
    const matchesCopilot = createManagedCommandMatcher('copilot-hook.sh')

    const codexPosix = buildCodexHookCommand('/Users/dev/.orca/agent-hooks/codex-hook.sh', 'darwin')
    expect(matchesCodex(`${codexPosix}; echo user`)).toBe(false)
    expect(
      matchesCodex(
        'if [ -n "${MY_USER_VAR-}" ] && [ -f "/Users/dev/.orca/agent-hooks/codex-hook.sh" ]; then /bin/sh "/Users/dev/.orca/agent-hooks/codex-hook.sh"; fi'
      )
    ).toBe(false)
    expect(
      matchesCodex(
        'C:\\Windows\\System32\\cmd.exe --% /d /v:off /c @"C:/Users/dev/.orca/agent-hooks/codex-hook.cmd" & echo user'
      )
    ).toBe(false)
    expect(
      matchesCopilot(
        'C:/Windows/System32/cmd.exe /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd SessionStart & echo user'
      )
    ).toBe(false)
    expect(
      matchesCursor(
        `/bin/sh -c ${quoteStartupArg(
          getCursorPosixManagedCommand('/Users/dev/.orca/agent-hooks/cursor-hook.sh', 'stop'),
          'posix'
        )}; echo user`
      )
    ).toBe(false)

    // Edited extra args, unknown Copilot events, mismatched/non-.orca PS, sibling args, and adversarial runtime-home inputs stay user-owned.
    const mg = createManagedCommandMatcher('grok-hook.cmd')
    const mc = createManagedCommandMatcher('claude-hook.cmd')
    const gp = 'C:\\Users\\dev\\.orca\\agent-hooks\\grok-hook.cmd'
    const pn = 'if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE'
    const badGrok = [
      `C:/Windows/System32/cmd.exe /d/v:off/c "(${pn} exit 0) & if exist ${gp} (call ${gp} mine 2>nul || exit /b 0)"`,
      wrapWindowsHookCommand(gp, {}, { args: ['mine'] }),
      `if (-not ($env:ORCA_PANE_KEY -or $env:ORCA_AGENT_PANE)) { exit 0 }; if (Test-Path -LiteralPath 'C:\\User\\agent-hooks\\grok-hook.cmd' -PathType Leaf) { & 'C:\\User\\agent-hooks\\grok-hook.cmd'; exit $LASTEXITCODE }`
    ]
    const grokRows = badGrok.map((command) => ({ command }))
    expect(!badGrok.some(mg) && removeManagedCommands(grokRows, mg).length === 3).toBe(true)
    const cpBad = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${pn} (echo {}& exit 0)) & if exist C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd (call C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd mine 2>nul || exit /b 0) else (echo {})"`
    expect(matchesCopilot(cpBad)).toBe(false)
    const kept = [
      { command: gp, args: ['--custom'] },
      { command: 'C:\\Tools\\agent-hooks\\orca-agent-hook.exe', args: ['claude'] }
    ]
    expect(removeManagedCommands(kept, mg)).toEqual(kept)
    expect(removeManagedCommands(kept, mc)).toEqual(kept)
    const cSp = 'C:\\Users\\Alice Smith\\.orca\\agent-hooks\\claude-hook.cmd'
    const rt = wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true })
    const cEnc = wrapWindowsHookCommand(cSp, {}, { fallbackStdout: '{}' })
    const cAlt = rt.replaceAll(
      '${HOME-}/.orca/agent-hooks/claude-hook.cmd',
      '/tmp/agent-hooks/claude-hook.cmd'
    )
    const badClaude = [
      cEnc.replace(/^[^\s]+/, 'X:/Tools/pwsh.exe'),
      wrapWindowsHookCommand(cSp, { ORCA_MY_TEAM: 'X' }, { fallbackStdout: '{}' }),
      cAlt,
      `${rt.slice(0, rt.lastIndexOf(' ;; *) ') + 7)}if ${'[ -n "${HOME-}" ]; then /agent-hooks/claude-hook.sh; elif '.repeat(2000)}bad; then bad; fi ;; esac; fi`,
      `${rt.slice(0, rt.indexOf('; else ', rt.indexOf('-EncodedCommand ')) + 7)}${rt.slice(rt.indexOf('; fi; else '))}`
    ]
    expect(badClaude.some(mc)).toBe(false)
    const cs = 'C:\\Users\\Alice Smith\\.orca\\agent-hooks\\cursor-hook.cmd'
    const cP = getCursorWindowsManagedCommand(cs, 'beforeSubmitPrompt')
    const cS = getCursorWindowsManagedCommand(cs, 'stop')
    const ed = (c: string, a: string, b: string) =>
      c.replace(/([A-Za-z0-9+/=]+)$/, (x) =>
        Buffer.from(Buffer.from(x, 'base64').toString('utf16le').replace(a, b), 'utf16le').toString(
          'base64'
        )
      )
    const ct = '{"continue":true}'
    const badCur = [
      cP.replace(`echo ${ct}`, 'echo {}'),
      ed(cP, `RESPONSE = '${ct}'`, "RESPONSE = '{}'"),
      ed(cP, `$env:ORCA_CURSOR_HOOK_RESPONSE = '${ct}'; `, ''),
      ed(cS, "LASTEXITCODE }; Write-Output '{}'", `LASTEXITCODE }; Write-Output '${ct}'`)
    ]
    expect(matchesCursor(cP) && matchesCursor(cS) && !badCur.some(matchesCursor)).toBe(true)
  })
})
