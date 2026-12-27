import { describe, expect, it } from 'vitest'
import { createManagedCommandMatcher } from './managed-hook-command-matching'
import { buildCodexHookCommand } from '../../../codex/hooks/definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  CODEX_EVENTS
} from '../../../codex/hooks/definitions/codex-hook-definition'
import { planRealHomeCodexHookEntries } from '../../../codex/hooks/reconciliation/codex-real-home-hook-entry-plan'
import { getPosixManagedCommand as getCursorPosixManagedCommand } from '../../../cursor/hook-script'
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
  })
})
