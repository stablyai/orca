import { describe, expect, it } from 'vitest'
import { createManagedCommandMatcher, removeManagedCommands } from './managed-hook-command-matching'
import { unquoteSinglePosixToken } from './posix-condition-clauses'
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
import {
  buildPosixPaneEarlyExitCommand,
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD,
  WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import { buildCodexHookCommand } from '../../../codex/hooks/definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  CODEX_EVENTS,
  wrapReadablePosixHookCommand
} from '../../../codex/hooks/definitions/codex-hook-definition'
import { buildCodexRemoteHookCommand } from '../../../codex/hooks/installation/codex-hook-remote-install'
import { planRealHomeCodexHookEntries } from '../../../codex/hooks/reconciliation/codex-real-home-hook-entry-plan'
import {
  getPosixManagedCommand as getCursorPosixManagedCommand,
  getWindowsManagedCommand as getCursorWindowsManagedCommand,
  isCursorManagedCommand
} from '../../../cursor/hook-script'
import { getPosixManagedCommand as getCopilotPosixManagedCommand } from '../../../copilot/copilot-managed-hook-definitions'
import { getManagedStatusLineCommand } from '../../../claude/hooks/statusline-script'
import { getJcodeManagedCommand } from '../../../jcode/hook-settings'
import { getAntigravityPosixManagedCommand as getAgyPosix } from '../../../antigravity/hook-command'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import { createAntigravityManagedCommandMatcher } from '../../../antigravity/hooks-json-bundle'
import { getAntigravityTuiStatePosixCommand as getAgyTui } from '../../../antigravity/tui-state-settings'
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
    expect(matchesKiro(wrapPosixHookCommand('/Users/dev/.orca/agent-hooks/kiro-hook.sh'))).toBe(
      true
    )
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
      { ORCA_ANTIGRAVITY_EVENT: 'PostToolUse' },
      { fallbackStdout: '{}', stdinMayStayOpen: true }
    )
    expect(
      matchesAntigravity(`/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${agyInner}`)}`)
    ).toBe(true)

    // Historical form 2, current form 3, future form 4, and historical/current WSL/SSH commands stay owned.
    const matchesCodex = createManagedCommandMatcher('codex-hook.sh')
    const codexForm2 = `: orca-agent-hook-form=2; if [ -n "\${ORCA_PANE_KEY-}" ] && [ -n "\${ORCA_AGENT_HOOK_ROOT-}" ] && [ -f "\${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" ]; then /bin/sh "\${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" || :; elif [ -z "\${ORCA_AGENT_HOOK_ROOT-}" ] && [ -n "\${ORCA_PANE_KEY-}" ] && [ -n "\${ORCA_AGENT_HOOK_PORT-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/codex-hook.sh" ]; then /bin/sh "\${HOME-}/.orca/agent-hooks/codex-hook.sh" || :; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    const codexForm4 = buildCodexHookCommand(
      '/Users/dev/.orca/agent-hooks/codex-hook.sh',
      'darwin'
    ).replace('orca-agent-hook-form=3', 'orca-agent-hook-form=4')
    const codexScriptPath = '/home/dev/.orca/agent-hooks/codex-hook.sh'
    const readableCurrent = wrapReadablePosixHookCommand(codexScriptPath)
    const sshOrdinaryCurrent = buildCodexRemoteHookCommand(codexScriptPath, false)
    const sshOrdinaryHistorical = `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f '${codexScriptPath}' ] && [ -r '${codexScriptPath}' ] && [ -x '${codexScriptPath}' ]; then /bin/sh '${codexScriptPath}'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    const readableHistorical = `if [ -f '${codexScriptPath}' ] && [ -r '${codexScriptPath}' ]; then /bin/sh '${codexScriptPath}'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    expect(matchesCodex(codexForm2)).toBe(true)
    expect(matchesCodex(codexForm4)).toBe(true)
    expect(matchesCodex(readableCurrent)).toBe(true)
    expect(
      matchesCodex(
        wrapReadablePosixHookCommand("/home/o'brien/a ] && [ -r b/.orca/agent-hooks/codex-hook.sh")
      )
    ).toBe(true)
    expect(matchesCodex(sshOrdinaryCurrent)).toBe(true)
    expect(
      matchesCodex(
        buildCodexRemoteHookCommand("/home/o'brien/.orca/agent-hooks/codex-hook.sh", false)
      )
    ).toBe(true)
    expect(matchesCodex(sshOrdinaryHistorical)).toBe(true)
    expect(matchesCodex(readableHistorical)).toBe(true)

    // User-edited unmarked Codex wrappers must be rejected and survive removeManagedCommands.
    const editedCodexWrappers = [
      `${readableCurrent}; echo user`,
      readableCurrent.replace('; if ', '; echo user; if '),
      readableCurrent.replace('; if ', `; ${POSIX_HOOK_ASYNC_FLAG}if `),
      readableCurrent.replace('${ORCA_AGENT_PANE-}', ''),
      sshOrdinaryCurrent.replace('${ORCA_AGENT_PANE-}', ''),
      readableCurrent.replace('then /bin/sh', 'then MY_FLAG=custom /bin/sh'),
      sshOrdinaryCurrent.replace('then /bin/sh', 'then MY_FLAG=custom /bin/sh'),
      readableCurrent.replace('&& [ -r ', '&& [ -x '),
      readableCurrent.replace(`; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`, '; else exit 0; fi'),
      sshOrdinaryCurrent.replace(
        `; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`,
        '; else exit 0; fi'
      ),
      readableCurrent.replace(
        `&& [ -r '${codexScriptPath}' ]`,
        "&& [ -r '/other/.orca/agent-hooks/codex-hook.sh' ]"
      ),
      readableCurrent.replace(
        `then /bin/sh '${codexScriptPath}'`,
        "then /bin/sh '/other/.orca/agent-hooks/codex-hook.sh'"
      ),
      readableCurrent.replaceAll(`'${codexScriptPath}'`, `"${codexScriptPath}"`),
      readableCurrent.replaceAll('/home/dev/.orca/', '/opt/my-tools/'),
      sshOrdinaryCurrent.replaceAll('/home/dev/.orca/', '/opt/my-tools/'),
      readableCurrent.replaceAll('codex-hook.sh', 'codex-hook.ps1'),
      sshOrdinaryCurrent.replaceAll('codex-hook.sh', 'codex-hook.ps1')
    ]
    for (const edited of editedCodexWrappers) {
      expect(matchesCodex(edited), edited).toBe(false)
      expect(
        removeManagedCommands([{ hooks: [{ type: 'command', command: edited }] }], matchesCodex),
        edited
      ).toHaveLength(1)
    }
    expect(matchesKiro(readableCurrent)).toBe(false)
    expect(matchesKiro(sshOrdinaryCurrent)).toBe(false)
    expect(
      matchesKiro(
        wrapPosixHookCommand('/home/dev/.orca/agent-hooks/kiro-hook.sh').replace(
          '${ORCA_AGENT_PANE-}',
          ''
        )
      )
    ).toBe(false)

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

  it('keeps v1.4.316 downgrade compatibility and handler count 1 across new->old->new', () => {
    const M = createManagedCommandMatcher
    const g = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ]'
    const dr = POSIX_HOOK_STDIN_DRAIN_COMMAND
    const bg = POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND
    const base = '/Users/dev/.orca/agent-hooks'
    const envRe = /^\[ -[nz] "(?:\$\{(?:ORCA_PANE_KEY|ORCA_AGENT_PANE|HOME)-\})+" \]$/
    const isIf = (cmd: string, file: string) => {
      const m = cmd.trim().match(/^if ([\s\S]+?); then ([\s\S]+?); else ([\s\S]+?); fi$/)
      if (!m || (m[3] !== dr && m[3] !== bg)) {
        return false
      }
      const okP = (s: string) => unquoteSinglePosixToken(s)?.endsWith(`/agent-hooks/${file}`)
      const cOk = m[1]
        .split(' && ')
        .every((c) => envRe.test(c) || (/^\[ -[frx] /.test(c) && okP(c.slice(5, -2))))
      const b = m[2].replace(HOOK_PARENT_CAPTURE, '').replace(/^(?:[A-Z_]+='[^']*' )+/, '')
      return cOk && Boolean(okP(b.replace(/^\/bin\/sh /, '')))
    }
    const matchesV316 = (command: string, file: string) => {
      const t = command.trim()
      let r = t.startsWith('/bin/sh -c ') ? (unquoteSinglePosixToken(t.slice(11))?.trim() ?? '') : t
      r = r
        .replace(HOOK_PARENT_CAPTURE, '')
        .replace(/^\[ -n "\$\{ORCA_PANE_KEY-[^"\r\n]*" \]\s*\|\|\s*exit 0;\s*/, '')
      if (!r.startsWith('if [ -z "${HOME-}" ];')) {
        return isIf(r, file)
      }
      const b64 = r.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)/i)?.[1] ?? ''
      const ps = Buffer.from(b64, 'base64').toString('utf16le')
      const stem = file.replace(/\.sh$/, '')
      const noWin = r.includes(`win32*) if [ -f "\${HOME-}/.orca/agent-hooks/${stem}.cmd" ]`)
      const noPs = ps.startsWith("$ProgressPreference='SilentlyContinue'; try {")
      return noWin && noPs && isIf(r.match(/;; \*\) (if [\s\S]+?) ;; esac; fi$/)?.[1] ?? '', file)
    }

    const preEv = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'PreToolUse')!
    const slPs = Buffer.from(
      `$ProgressPreference='SilentlyContinue'; try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; $homePath = $env:HOME -replace '^/([A-Za-z])/', '$1:/'; $scriptPath = Join-Path $homePath '.orca\\agent-hooks\\claude-statusline.cmd'; if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }; ${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null; exit 0`,
      'utf16le'
    ).toString('base64')
    const wf = `${WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD}; ${dr}`
    const oldSl = `if [ -z "\${HOME-}" ]; then case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${wf} ;; *) ${dr} ;; esac; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) if [ -f "\${HOME-}/.orca/agent-hooks/claude-statusline.cmd" ]; then case "\${HOME-}" in *\\&*|*\\^*|*\\(*|*\\)*|*\\;*|*,*|*=*|*%*|*\\!*) if [ -f "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -EncodedCommand ${slPs}; else ${wf}; fi ;; *) "\${HOME-}/.orca/agent-hooks/claude-statusline.cmd" ;; esac; else ${wf}; fi ;; *) if ${g} && [ -f "\${HOME-}/.orca/agent-hooks/claude-statusline.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-statusline.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-statusline.sh" ]; then /bin/sh "\${HOME-}/.orca/agent-hooks/claude-statusline.sh"; else ${dr}; fi ;; esac; fi`
    const f3 = (p: string) => `[ -f ${p} ] && [ -r ${p} ] && [ -x ${p} ]`
    const [gp, ap, tp] = ['grok-hook.sh', 'antigravity-hook.sh', 'antigravity-tui-state.sh'].map(
      (f) => `${base}/${f}`
    )
    const cp = '"${HOME-}/.orca/agent-hooks/claude-hook.sh"'
    const oldG = `if ${g} && ${f3(`'${gp}'`)}; then /bin/sh '${gp}'; else ${dr}; fi`
    const oldPc = `if [ -n "\${HOME-}" ] && ${f3(cp)}; then ${HOOK_PARENT_CAPTURE}/bin/sh ${cp}; else ${dr}; fi`
    const oldA = `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}if ${g} && ${f3(`'${ap}'`)}; then ORCA_ANTIGRAVITY_EVENT='PreToolUse' /bin/sh '${ap}'; else ${bg}; fi`)}`
    const oldT = `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${g} || exit 0; if ${f3(`'${tp}'`)}; then /bin/sh '${tp}'; else ${bg}; fi`)}`
    const nPc = wrapRuntimeHomePosixHookCommand('claude-hook')
    const nSl = wrapRuntimeHomeHookCommand('claude-statusline')
    const mAgy = createAntigravityManagedCommandMatcher()
    const rows: [string, string, string, string, (c: string | undefined) => boolean][] = [
      ['silent POSIX', 'grok-hook.sh', oldG, wrapPosixHookCommand(gp), M('grok-hook.sh')],
      ['PostCompact', 'claude-hook.sh', oldPc, nPc, M('claude-hook.sh')],
      ['statusline', 'claude-statusline.sh', oldSl, nSl, M('claude-statusline.sh')],
      [
        'statusline held stdin',
        'claude-statusline.sh',
        oldSl,
        wrapRuntimeHomeHookCommand('claude-statusline', { stdinMayStayOpen: true }),
        M('claude-statusline.sh')
      ],
      ['agy PreToolUse', 'antigravity-hook.sh', oldA, getAgyPosix(ap, preEv), mAgy],
      ['agy TUI', 'antigravity-tui-state.sh', oldT, getAgyTui(tp), M('antigravity-tui-state.sh')]
    ]
    const u = { type: 'command' as const, command: 'echo user' }
    const cmds = (l: { hooks?: { command: string }[] }[]) =>
      l.flatMap((d) => d.hooks ?? []).map((h) => h.command)
    for (const [l, file, oldCmd, newCmd, matcher] of rows) {
      const oldM = (c: string | undefined) => typeof c === 'string' && matchesV316(c, file)
      expect(matcher(oldCmd) && matcher(newCmd) && oldM(newCmd), l).toBe(true)
      const init = [{ hooks: [u, { type: 'command' as const, command: newCmd }] }]
      const down = [
        ...removeManagedCommands(init, oldM),
        { hooks: [{ type: 'command' as const, command: oldCmd }] }
      ]
      const up = [
        ...removeManagedCommands(down, matcher),
        { hooks: [{ type: 'command' as const, command: newCmd }] }
      ]
      expect([cmds(down), cmds(up)], l).toEqual([
        [u.command, oldCmd],
        [u.command, newCmd]
      ])
    }
  })

  it('matches current, historical, and early-exit forms while keeping user edits', () => {
    const M = createManagedCommandMatcher
    const [mC, mG, mCo, mA, mX, mQ] =
      'claude-hook.sh gemini-hook.sh copilot-hook.sh antigravity-hook.sh codex-hook.sh qwen-code-hook.cmd'
        .split(' ')
        .map(M)
    const base = '/Users/dev/.orca/agent-hooks'
    const [dr, bg] = [POSIX_HOOK_STDIN_DRAIN_COMMAND, POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND]
    const stopEv = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'Stop')!
    const preEv = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'PreToolUse')!
    const ffe5Ps =
      'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAFcAcgBpAHQAZQAtAE8AdQB0AHAAdQB0ACAAJwB7AH0AJwA7ACAAZQB4AGkAdAAgADAAIAB9ADsAIAB0AHIAeQAgAHsAIABTAGUAdAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAALQBTAGMAbwBwAGUAIABQAHIAbwBjAGUAcwBzACAALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAEIAeQBwAGEAcwBzACAALQBGAG8AcgBjAGUAIAAtAEUAcgByAG8AcgBBAGMAdABpAG8AbgAgAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgB0AGkAbgB1AGUAIAB9ACAAYwBhAHQAYwBoACAAewB9ADsAIAAkAGgAbwBtAGUAUABhAHQAaAAgAD0AIAAkAGUAbgB2ADoASABPAE0ARQAgAC0AcgBlAHAAbABhAGMAZQAgACcAXgAvACgAWwBBAC0AWgBhAC0AegBdACkALwAnACwAIAAnACQAMQA6AC8AJwA7ACAAJABzAGMAcgBpAHAAdABQAGEAdABoACAAPQAgAEoAbwBpAG4ALQBQAGEAdABoACAAJABoAG8AbQBlAFAAYQB0AGgAIAAnAC4AbwByAGMAYQBcAGEAZwBlAG4AdAAtAGgAbwBvAGsAcwBcAGMAbABhAHUAZABlAC0AaABvAG8AawAuAGMAbQBkACcAOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACQAcwBjAHIAaQBwAHQAUABhAHQAaAAgAC0AUABhAHQAaABUAHkAcABlACAATABlAGEAZgApACAAewAgACYAIAAkAHMAYwByAGkAcAB0AFAAYQB0AGgAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAVwByAGkAdABlAC0ATwB1AHQAcAB1AHQAIAAnAHsAfQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAEgATwBPAEsAXwBQAE8AUgBUACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBBAEcARQBOAFQAXwBIAE8ATwBLAF8AVABPAEsARQBOACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBQAEEATgBFAF8ASwBFAFkAKQAgAHsAIABlAHgAaQB0ACAAMAAgAH0AOwAgAFsAQwBvAG4AcwBvAGwAZQBdADoAOgBJAG4ALgBSAGUAYQBkAFQAbwBFAG4AZAAoACkAIAB8ACAATwB1AHQALQBOAHUAbABsADsAIABlAHgAaQB0ACAAMAA='
    const v316Ps =
      'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIAB0AHIAeQAgAHsAIABTAGUAdAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAALQBTAGMAbwBwAGUAIABQAHIAbwBjAGUAcwBzACAALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAEIAeQBwAGEAcwBzACAALQBGAG8AcgBjAGUAIAAtAEUAcgByAG8AcgBBAGMAdABpAG8AbgAgAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgB0AGkAbgB1AGUAIAB9ACAAYwBhAHQAYwBoACAAewB9ADsAIAAkAGgAbwBtAGUAUABhAHQAaAAgAD0AIAAkAGUAbgB2ADoASABPAE0ARQAgAC0AcgBlAHAAbABhAGMAZQAgACcAXgAvACgAWwBBAC0AWgBhAC0AegBdACkALwAnACwAIAAnACQAMQA6AC8AJwA7ACAAJABzAGMAcgBpAHAAdABQAGEAdABoACAAPQAgAEoAbwBpAG4ALQBQAGEAdABoACAAJABoAG8AbQBlAFAAYQB0AGgAIAAnAC4AbwByAGMAYQBcAGEAZwBlAG4AdAAtAGgAbwBvAGsAcwBcAGMAbABhAHUAZABlAC0AaABvAG8AawAuAGMAbQBkACcAOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACQAcwBjAHIAaQBwAHQAUABhAHQAaAAgAC0AUABhAHQAaABUAHkAcABlACAATABlAGEAZgApACAAewAgACYAIAAkAHMAYwByAGkAcAB0AFAAYQB0AGgAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAVwByAGkAdABlAC0ATwB1AHQAcAB1AHQAIAAnAHsAfQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAEgATwBPAEsAXwBQAE8AUgBUACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBBAEcARQBOAFQAXwBIAE8ATwBLAF8AVABPAEsARQBOACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBQAEEATgBFAF8ASwBFAFkAKQAgAHsAIABlAHgAaQB0ACAAMAAgAH0AOwAgAFsAQwBvAG4AcwBvAGwAZQBdADoAOgBJAG4ALgBSAGUAYQBkAFQAbwBFAG4AZAAoACkAIAB8ACAATwB1AHQALQBOAHUAbABsADsAIABlAHgAaQB0ACAAMAA='
    const wf = `printf '{}\\n'; ${WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD}; ${dr}`
    const mkRt = (ps: string, wp: string) =>
      `if [ -z "\${HOME-}" ]; then case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${wf} ;; *) ${POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND} ;; esac; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) if ${wp}[ -f "\${HOME-}/.orca/agent-hooks/claude-hook.cmd" ]; then case "\${HOME-}" in *\\&*|*\\^*|*\\(*|*\\)*|*\\;*|*,*|*=*|*%*|*\\!*) if [ -f "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -EncodedCommand ${ps}; else ${wf}; fi ;; *) "\${HOME-}/.orca/agent-hooks/claude-hook.cmd" ;; esac; else ${wf}; fi ;; *) if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ${HOOK_PARENT_CAPTURE}/bin/sh "\${HOME-}/.orca/agent-hooks/claude-hook.sh"; else ${POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND}; fi ;; esac; fi`
    const pg = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] && '
    const [ffe5C, v316C] = [mkRt(ffe5Ps, pg), mkRt(v316Ps, '')]
    const pExit = (r: string) =>
      `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true, fallbackStdout: r })}; `
    const mkIf = (file: string, g: string, e: string, fb: string) =>
      `if ${g}[ -f '${base}/${file}' ] && [ -r '${base}/${file}' ] && [ -x '${base}/${file}' ]; then ${e}/bin/sh '${base}/${file}'; else ${fb}; fi`
    const curC = wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true })
    const gem = wrapPosixHookCommand(`${base}/gemini-hook.sh`, {}, { fallbackStdout: '{}' })
    const cop = getCopilotPosixManagedCommand(`${base}/copilot-hook.sh`, 'SessionStart')
    const agyStop = getAgyPosix(`${base}/antigravity-hook.sh`, stopEv)
    const codex = buildCodexHookCommand(`${base}/codex-hook.sh`, 'darwin')
    const ec4fBody = v316C.replace(
      `${pg}[ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]`,
      '[ -f "${HOME-}/.orca/agent-hooks/claude-hook.sh" ]'
    )
    const unpfxC = v316C
      .replaceAll(wf, "printf '{}\\n'; exit 0")
      .replaceAll(POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND, "printf '{}\\n'; exit 0")
    const qwen = (cond: string) =>
      `if (-not (${cond})) { Write-Output '{}'; exit 0 }; $scriptPath = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\qwen-code-hook.cmd'; if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }; [Console]::In.ReadToEnd() | Out-Null; Write-Output '{}'; exit 0`
    const [p0, copEv] = [pExit('{}'), "ORCA_COPILOT_HOOK_EVENT='SessionStart' "]
    const eGem = `${p0}${mkIf('gemini-hook.sh', '', '', `printf '%s\\n' '{}'; ${dr}`)}`
    const eCop = `${p0}${mkIf('copilot-hook.sh', '', "ORCA_COPILOT_HOOK_EVENT='PreToolUse' ", `printf '%s\\n' '{}'; ${dr}`)}`
    const curEarly = `/bin/sh -c ${quoteStartupArg(`${pExit('{"continue":true}')}${mkIf('cursor-hook.sh', '', `ORCA_CURSOR_HOOK_RESPONSE='{"continue":true}' `, `printf '%s\\n' '{"continue":true}'; ${dr}`)}`, 'posix')}`
    const agyEarly = `/bin/sh -c ${quotePosixShell(`${pExit('{"decision":""}')}${mkIf('antigravity-hook.sh', '', `${HOOK_PARENT_CAPTURE}ORCA_ANTIGRAVITY_EVENT='Stop' `, `printf '%s\\n' '{"decision":""}'; ${bg}`)}`)}`
    const agyUnpfx = `/bin/sh -c ${quotePosixShell(mkIf('antigravity-hook.sh', pg, `${HOOK_PARENT_CAPTURE}ORCA_ANTIGRAVITY_EVENT='Stop' `, `printf '%s\\n' '{"decision":""}'; exit 0`))}`
    // Frozen 4c8a3e3f25c^ Cursor beforeShellExecution commands (before #45522 removed {"permission":"allow"}).
    const curPermPosix =
      "if [ -n \"${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}\" ] && [ -f '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ] && [ -r '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ] && [ -x '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ]; then ORCA_CURSOR_HOOK_RESPONSE='{\"permission\":\"allow\"}' /bin/sh '/Users/dev/.orca/agent-hooks/cursor-hook.sh'; else printf '%s\\n' '{\"permission\":\"allow\"}'; { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi"
    const curPermManaged =
      "/bin/sh -c 'if [ -n \"${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}\" ] && [ -f '\"'\"'/Users/dev/.orca/agent-hooks/cursor-hook.sh'\"'\"' ] && [ -r '\"'\"'/Users/dev/.orca/agent-hooks/cursor-hook.sh'\"'\"' ] && [ -x '\"'\"'/Users/dev/.orca/agent-hooks/cursor-hook.sh'\"'\"' ]; then ORCA_CURSOR_HOOK_RESPONSE='\"'\"'{\"permission\":\"allow\"}'\"'\"' /bin/sh '\"'\"'/Users/dev/.orca/agent-hooks/cursor-hook.sh'\"'\"'; else printf '\"'\"'%s'\"\\\\\"'n'\"'\"' '\"'\"'{\"permission\":\"allow\"}'\"'\"'; { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'"
    const curPermPosixQuoted =
      "if [ -n \"${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}\" ] && [ -f '/Users/Jane O'\\''Connor/.orca/agent-hooks/cursor-hook.sh' ] && [ -r '/Users/Jane O'\\''Connor/.orca/agent-hooks/cursor-hook.sh' ] && [ -x '/Users/Jane O'\\''Connor/.orca/agent-hooks/cursor-hook.sh' ]; then ORCA_CURSOR_HOOK_RESPONSE='{\"permission\":\"allow\"}' /bin/sh '/Users/Jane O'\\''Connor/.orca/agent-hooks/cursor-hook.sh'; else printf '%s\\n' '{\"permission\":\"allow\"}'; { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi"
    const curPermManagedQuoted =
      '/bin/sh -c \'if [ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] && [ -f \'"\'"\'/Users/Jane O\'"\'""\\\\""\'""\'"\'Connor/.orca/agent-hooks/cursor-hook.sh\'"\'"\' ] && [ -r \'"\'"\'/Users/Jane O\'"\'""\\\\""\'""\'"\'Connor/.orca/agent-hooks/cursor-hook.sh\'"\'"\' ] && [ -x \'"\'"\'/Users/Jane O\'"\'""\\\\""\'""\'"\'Connor/.orca/agent-hooks/cursor-hook.sh\'"\'"\' ]; then ORCA_CURSOR_HOOK_RESPONSE=\'"\'"\'{"permission":"allow"}\'"\'"\' /bin/sh \'"\'"\'/Users/Jane O\'"\'""\\\\""\'""\'"\'Connor/.orca/agent-hooks/cursor-hook.sh\'"\'"\'; else printf \'"\'"\'%s\'"\\\\"\'n\'"\'"\' \'"\'"\'{"permission":"allow"}\'"\'"\'; { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi\''

    const owned: [string, (c: string | undefined) => boolean, string][] = [
      ['current claude', mC, curC],
      ['current PostCompact', mC, wrapRuntimeHomePosixHookCommand('claude-hook')],
      ['current agy PreToolUse', mA, getAgyPosix(`${base}/antigravity-hook.sh`, preEv)],
      ['v1.4.316 claude', mC, v316C],
      ['ffe5f7c74e4 claude', mC, ffe5C],
      ['ffe5f7c74e4 async', mC, `${POSIX_HOOK_ASYNC_FLAG}${ffe5C}`],
      ['early-exit claude', mC, `${p0}${ec4fBody}`],
      ['early-exit async', mC, `${p0}${POSIX_HOOK_ASYNC_FLAG}${ec4fBody}`],
      ['early-exit gemini', mG, eGem],
      ['early-exit copilot', mCo, eCop],
      ['early-exit cursor', isCursorManagedCommand, curEarly],
      ['early-exit agy', mA, agyEarly],
      ['unprefixed claude', mC, unpfxC],
      ['unprefixed gemini', mG, mkIf('gemini-hook.sh', pg, '', "printf '%s\\n' '{}'; exit 0")],
      ['unprefixed agy', mA, agyUnpfx],
      ['historical cursor perm POSIX', isCursorManagedCommand, curPermPosix],
      ['historical cursor perm managed', isCursorManagedCommand, curPermManaged],
      [
        'historical cursor perm POSIX (space+apostrophe)',
        isCursorManagedCommand,
        curPermPosixQuoted
      ],
      [
        'historical cursor perm managed (space+apostrophe)',
        isCursorManagedCommand,
        curPermManagedQuoted
      ],
      ['Qwen post-drain {}', mQ, qwen('$env:ORCA_PANE_KEY -or $env:ORCA_AGENT_PANE')]
    ]
    const u = { type: 'command' as const, command: 'echo user' }
    for (const [l, matcher, cmd] of owned) {
      expect(matcher(cmd), l).toBe(true)
      const list = [{ hooks: [u, { type: 'command' as const, command: cmd }] }]
      expect(removeManagedCommands(list, matcher)[0]?.hooks, l).toEqual([u])
      expect(removeManagedCommands([{ command: u.command }, { command: cmd }], matcher), l).toEqual(
        [{ command: u.command }]
      )
    }

    const cCmd = 'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\cursor-hook.cmd'
    const cWin = getCursorWindowsManagedCommand(cCmd, 'beforeSubmitPrompt')
    const [, cPfx, cB64] = cWin.match(/^(.*-EncodedCommand\s+)([A-Za-z0-9+/=]+)$/i)!
    const moved = `${cPfx}${Buffer.from(Buffer.from(cB64, 'base64').toString('utf16le').replace(`; Write-Output '{"continue":true}'; if (`, '; if (').replace('[Console]::In.ReadToEnd() | Out-Null; ', `[Console]::In.ReadToEnd() | Out-Null; Write-Output '{"continue":true}'; `), 'utf16le').toString('base64')}`
    const psE = { TEAM_MODE: 'custom', ORCA_CURSOR_HOOK_RESPONSE: '{}' }
    const psOpt = { fallbackStdout: '{}', includePaneGuard: false }
    const psBody = buildWindowsHookPowerShellCommand(cCmd, psE, psOpt)
    const psEnv = wrapWindowsPowerShellEncodedCommand(psBody, { paneGuardFallback: '{}' })
    const copW = 'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\copilot-hook.cmd'
    const copPs = wrapWindowsHookCommand(copW, { ORCA_COPILOT_HOOK_EVENT: 'TeamCustom' })
    const flip = (s: string) => s.replaceAll('[ -n "${ORCA_PANE_KEY-', '[ -z "${ORCA_PANE_KEY-')
    const claudeEnv = curC.replace('/bin/sh "${HOME-}', 'TEAM_MODE=custom /bin/sh "${HOME-}')
    const agyEnv = agyStop.replace('ORCA_ANTIGRAVITY', 'TEAM_MODE=custom ORCA_ANTIGRAVITY')
    const caseArm = curC.replace('case "${HOME-}" in ', 'case "${HOME-}" in custom) echo user ;; ')
    const perm = '{"permission":"allow"}'
    const curPermEnvPrefix = `ORCA_CURSOR_HOOK_RESPONSE='${perm}' `
    const curPermBranch = curPermPosix.slice('if '.length, curPermPosix.indexOf('; else '))
    const curPermElif = `if ${curPermBranch}; elif ${curPermBranch.replace(curPermEnvPrefix, "ORCA_CURSOR_HOOK_RESPONSE='{}' ")}; else printf '%s\\n' '{}'; ${dr}; fi`
    const userEdited: [string, (c: string | undefined) => boolean, string][] = [
      ['-n/-z gemini', mG, flip(gem)],
      ['-n/-z claude', mC, flip(curC)],
      ['-n/-z codex', mX, flip(codex)],
      ['no reply gemini', mG, gem.replace("printf '%s\\n' '{}'; ", '')],
      ['no reply exit 0', mCo, mkIf('copilot-hook.sh', pg, copEv, 'exit 0')],
      ['env claude', mC, claudeEnv],
      ['env agy', mA, agyEnv],
      ['env PS', isCursorManagedCommand, psEnv],
      ['Copilot event POSIX', mCo, cop.replace('SessionStart', 'TeamCustom')],
      ['Copilot event PS', mCo, copPs],
      ['Cursor after drain', isCursorManagedCommand, moved],
      [
        'Cursor perm altered fallback',
        isCursorManagedCommand,
        curPermPosix.replace(`printf '%s\\n' '${perm}'`, "printf '%s\\n' '{}'")
      ],
      [
        'Cursor perm altered env',
        isCursorManagedCommand,
        curPermPosix.replace(curPermEnvPrefix, "ORCA_CURSOR_HOOK_RESPONSE='{}' ")
      ],
      [
        'Cursor perm missing env',
        isCursorManagedCommand,
        curPermPosix.replace(curPermEnvPrefix, '')
      ],
      [
        'Cursor perm missing fallback',
        isCursorManagedCommand,
        curPermPosix.replace(`printf '%s\\n' '${perm}'; `, '')
      ],
      [
        'Cursor perm direct assign',
        isCursorManagedCommand,
        `${curPermEnvPrefix}/bin/sh '${base}/cursor-hook.sh'`
      ],
      [
        'Cursor perm early-exit reply',
        isCursorManagedCommand,
        `${pExit(perm)}${mkIf('cursor-hook.sh', '', curPermEnvPrefix, `printf '%s\\n' '${perm}'; ${dr}`)}`
      ],
      [
        'Cursor perm early-exit {}',
        isCursorManagedCommand,
        `${p0}${mkIf('cursor-hook.sh', '', curPermEnvPrefix, `printf '%s\\n' '${perm}'; ${dr}`)}`
      ],
      ['Cursor perm no-drain exit 0', isCursorManagedCommand, curPermPosix.replace(dr, 'exit 0')],
      ['Cursor perm no-drain colon', isCursorManagedCommand, curPermPosix.replace(dr, ':')],
      ['Cursor perm elif override', isCursorManagedCommand, curPermElif],
      [
        'Cursor perm different invocation path',
        isCursorManagedCommand,
        curPermPosix.replace(
          `/bin/sh '${base}/cursor-hook.sh'`,
          "/bin/sh '/other/.orca/agent-hooks/cursor-hook.sh'"
        )
      ],
      [
        'Cursor perm missing -x test',
        isCursorManagedCommand,
        curPermPosix.replace(` && [ -x '${base}/cursor-hook.sh' ]`, '')
      ],
      [
        'Cursor perm bash instead of /bin/sh',
        isCursorManagedCommand,
        curPermPosix.replace(`/bin/sh '${base}/cursor-hook.sh'`, `bash '${base}/cursor-hook.sh'`)
      ],
      [
        'Cursor perm added || :',
        isCursorManagedCommand,
        curPermPosix.replace(
          `/bin/sh '${base}/cursor-hook.sh'`,
          `/bin/sh '${base}/cursor-hook.sh' || :`
        )
      ],
      ['case arm', mC, caseArm],
      ['Qwen alias removed', mQ, qwen('$env:ORCA_PANE_KEY')]
    ]
    for (const [l, matcher, cmd] of userEdited) {
      expect(matcher(cmd), l).toBe(false)
      const list = [{ hooks: [{ type: 'command' as const, command: cmd }] }]
      expect(removeManagedCommands(list, matcher), l).toHaveLength(1)
      expect(removeManagedCommands([{ command: cmd }], matcher), l).toHaveLength(1)
    }
  })
})
