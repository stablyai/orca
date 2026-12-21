import { describe, expect, it } from 'vitest'
import { createManagedCommandMatcher } from './managed-hook-command-matching'
import {
  insertAfterPosixPaneEarlyExit,
  POSIX_HOOK_ASYNC_FLAG,
  POSIX_PANE_EARLY_EXIT_PREFIXES,
  wrapPosixHookCommand
} from './posix-hook-command'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from './runtime-home-hook-command'
import { wrapWindowsBatchHookCommand } from './windows-direct-cmd-hook-command'
import { buildWindowsHookPowerShellCommand, wrapWindowsHookCommand } from './windows-hook-command'
import {
  getWindowsSystem32Path,
  wrapWindowsPowerShellEncodedCommand
} from './windows-powershell-hook-launcher'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND
} from '../scripts/hook-stdin-contract'
import { buildCodexHookCommand } from '../../../codex/hooks/definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  CODEX_EVENTS,
  wrapReadablePosixHookCommand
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
import { getAntigravityPosixManagedCommand } from '../../../antigravity/hook-command'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import { getAntigravityTuiStatePosixCommand } from '../../../antigravity/tui-state-settings'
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
        { fallbackStdout: '{"continue":true}' }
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
        `if defined ORCA_PANE_KEY ${wrapWindowsBatchHookCommand('C:\\Users\\Jane Doe\\.orca\\agent-hooks\\kiro-hook.cmd')}`
      )
    ).toBe(true)

    const matchesClaude = createManagedCommandMatcher('claude-hook.sh')
    const currentClaude = wrapRuntimeHomeHookCommand('claude-hook', {
      neutralJsonWhenMissing: true
    })
    expect(matchesClaude(wrapRuntimeHomeHookCommand('claude-hook'))).toBe(true)
    expect(matchesClaude(currentClaude)).toBe(true)
    expect(matchesClaude(wrapRuntimeHomePosixHookCommand('claude-hook'))).toBe(true)
    const claudeAsync = insertAfterPosixPaneEarlyExit(currentClaude, POSIX_HOOK_ASYNC_FLAG)
    expect(matchesClaude(claudeAsync)).toBe(true)
    expect(matchesClaude(`${claudeAsync}; echo user`)).toBe(false)
    expect(matchesClaude(`${POSIX_HOOK_ASYNC_FLAG}${currentClaude}`)).toBe(false)

    // Historical pre-early-exit Claude forms (posixExecDrain true/false, PostCompact, leading async) stay owned.
    const historicalClaudeBody = currentClaude.slice(
      POSIX_PANE_EARLY_EXIT_PREFIXES.find((prefix) => currentClaude.startsWith(prefix))!.length
    )
    const historicalClaudeNoExec = historicalClaudeBody.replaceAll(
      POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
      `${POSIX_HOOK_STDIN_DRAIN_COMMAND}; printf '{}\\n'`
    )
    expect(matchesClaude(historicalClaudeBody)).toBe(true)
    expect(matchesClaude(historicalClaudeNoExec)).toBe(true)
    expect(matchesClaude(`${POSIX_HOOK_ASYNC_FLAG}${historicalClaudeBody}`)).toBe(true)
    expect(
      matchesClaude(
        `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -n "\${HOME-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ${HOOK_PARENT_CAPTURE}/bin/sh "\${HOME-}/.orca/agent-hooks/claude-hook.sh"; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
      )
    ).toBe(true)
    expect(matchesClaude(`${POSIX_HOOK_ASYNC_FLAG}echo user; ${historicalClaudeBody}`)).toBe(false)

    const matchesAntigravity = createManagedCommandMatcher('antigravity-hook.sh')
    for (const event of ANTIGRAVITY_EVENTS) {
      expect(
        matchesAntigravity(
          getAntigravityPosixManagedCommand(
            '/Users/dev/.orca/agent-hooks/antigravity-hook.sh',
            event
          )
        ),
        event.eventName
      ).toBe(true)
    }
    expect(
      createManagedCommandMatcher('antigravity-tui-state.sh')(
        getAntigravityTuiStatePosixCommand('/Users/dev/.orca/agent-hooks/antigravity-tui-state.sh')
      )
    ).toBe(true)
    // Historical Antigravity forms with leading HOOK_PARENT_CAPTURE and pre-#44660 PreToolUse stay owned.
    const agyLegacyInner = `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f '/Users/dev/.orca/agent-hooks/antigravity-hook.sh' ] && [ -r '/Users/dev/.orca/agent-hooks/antigravity-hook.sh' ] && [ -x '/Users/dev/.orca/agent-hooks/antigravity-hook.sh' ]; then ORCA_ANTIGRAVITY_EVENT='PreToolUse' /bin/sh '/Users/dev/.orca/agent-hooks/antigravity-hook.sh'; else printf '%s\\n' '{"decision":"ask"}'; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    expect(
      matchesAntigravity(`/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${agyLegacyInner}`)}`)
    ).toBe(true)
    const agyTuiLegacyInner = `[ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] || exit 0; if [ -f '/Users/dev/.orca/agent-hooks/antigravity-tui-state.sh' ] && [ -r '/Users/dev/.orca/agent-hooks/antigravity-tui-state.sh' ] && [ -x '/Users/dev/.orca/agent-hooks/antigravity-tui-state.sh' ]; then /bin/sh '/Users/dev/.orca/agent-hooks/antigravity-tui-state.sh'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    expect(
      createManagedCommandMatcher('antigravity-tui-state.sh')(
        `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${agyTuiLegacyInner}`)}`
      )
    ).toBe(true)

    // Historical pre-#45522 Cursor allow fallback stays owned for migration/uninstall.
    expect(
      isCursorManagedCommand(
        `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ]; then ORCA_CURSOR_HOOK_RESPONSE='{"permission":"allow"}' /bin/sh '/Users/dev/.orca/agent-hooks/cursor-hook.sh'; else printf '%s\\n' '{"permission":"allow"}'; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
      )
    ).toBe(true)

    // Historical form 2, current form 3, future form 4, and historical/current WSL/SSH readable commands stay owned.
    const matchesCodex = createManagedCommandMatcher('codex-hook.sh')
    const codexForm2 = `: orca-agent-hook-form=2; if [ -n "\${ORCA_PANE_KEY-}" ] && [ -n "\${ORCA_AGENT_HOOK_ROOT-}" ] && [ -f "\${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" ]; then /bin/sh "\${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" || :; elif [ -z "\${ORCA_AGENT_HOOK_ROOT-}" ] && [ -n "\${ORCA_PANE_KEY-}" ] && [ -n "\${ORCA_AGENT_HOOK_PORT-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/codex-hook.sh" ]; then /bin/sh "\${HOME-}/.orca/agent-hooks/codex-hook.sh" || :; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    const codexForm4 = buildCodexHookCommand(
      '/Users/dev/.orca/agent-hooks/codex-hook.sh',
      'darwin'
    ).replace('orca-agent-hook-form=3', 'orca-agent-hook-form=4')
    const readableCurrent = wrapReadablePosixHookCommand(
      '/home/dev/.orca/agent-hooks/codex-hook.sh'
    )
    const readableHistorical = `if [ -f '/home/dev/.orca/agent-hooks/codex-hook.sh' ] && [ -r '/home/dev/.orca/agent-hooks/codex-hook.sh' ]; then /bin/sh '/home/dev/.orca/agent-hooks/codex-hook.sh'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    expect(matchesCodex(codexForm2)).toBe(true)
    expect(matchesCodex(codexForm4)).toBe(true)
    expect(matchesCodex(readableCurrent)).toBe(true)
    expect(matchesCodex(readableHistorical)).toBe(true)
    expect(matchesCodex(`${readableCurrent}; echo user`)).toBe(false)

    const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const jcodeCmd = getJcodeManagedCommand('C:\\Users\\dev\\.orca\\agent-hooks\\jcode-hook.cmd')
      expect(createManagedCommandMatcher('jcode-hook.cmd')(jcodeCmd)).toBe(true)
      expect(createManagedCommandMatcher('jcode-hook.cmd')(`${jcodeCmd} & echo user`)).toBe(false)

      const statusLineCmd = getManagedStatusLineCommand(
        'C:\\Users\\dev\\.orca\\agent-hooks\\claude-statusline.cmd'
      )
      expect(createManagedCommandMatcher('claude-statusline.cmd')(statusLineCmd)).toBe(true)
    } finally {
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

    // Reject non-allowed reply literals, injected shell code, and unknown pane env vars in prefixes/fallbacks.
    const cursorBase =
      "if [ -f '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ] && [ -r '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ] && [ -x '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ]; then /bin/sh '/Users/dev/.orca/agent-hooks/cursor-hook.sh'; else " +
      `${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    expect(
      matchesCursor(
        `[ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] || { printf '%s\\n' '{"decision":"allow"}'; exit 0; }; ${cursorBase}`
      )
    ).toBe(false)
    expect(
      matchesCursor(
        `[ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] || { printf '%s\\n' '{}'; echo user; exit 0; }; ${cursorBase}`
      )
    ).toBe(false)
    expect(matchesCursor(`[ -n "\${ORCA_PANE_KEY-}\${USER_VAR-}" ] || exit 0; ${cursorBase}`)).toBe(
      false
    )
    expect(
      matchesCursor(
        `[ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] || exit 0; echo user; ${cursorBase}`
      )
    ).toBe(false)
    expect(
      matchesCursor(
        `if [ -f '/Users/dev/.orca/agent-hooks/cursor-hook.sh' ]; then /bin/sh '/Users/dev/.orca/agent-hooks/cursor-hook.sh'; else printf '%s\\n' '{"decision":"allow"}'; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
      )
    ).toBe(false)
    expect(
      matchesCursor(
        wrapWindowsPowerShellEncodedCommand(
          buildWindowsHookPowerShellCommand(
            'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
            {},
            {
              fallbackStdout: '{"decision":"allow"}'
            }
          ),
          { paneGuardFallback: '{"decision":"allow"}' }
        )
      )
    ).toBe(false)
    expect(
      matchesCursor(
        `${POSIX_PANE_EARLY_EXIT_PREFIXES[0]}${POSIX_HOOK_ASYNC_FLAG}echo user; ${cursorBase}`
      )
    ).toBe(false)
    expect(
      matchesCursor(
        `[ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] || { printf '%s\\n' '{"permission":"allow"}'; exit 0; }; ${cursorBase}`
      )
    ).toBe(false)
    expect(
      matchesCursor(
        `/bin/sh -c ${quotePosixShell(`${POSIX_PANE_EARLY_EXIT_PREFIXES[0]}${cursorBase}; echo user`)}`
      )
    ).toBe(false)
  })
})
