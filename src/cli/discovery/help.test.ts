import { describe, expect, it, vi } from 'vitest'
import type { CommandSpec } from './command-spec'
import { printHelp } from './help'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

function printed(call: () => void): string {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    call()
    return String(log.mock.calls[0]?.[0] ?? '')
  } finally {
    log.mockRestore()
  }
}

describe('printHelp for an unknown help topic', () => {
  it('prints a short recovery hint instead of the full manual', () => {
    const command = resolveInvokedCliCommand()
    const text = printed(() => printHelp([], ['nonsense']))

    expect(text).toBe(`Unknown command: nonsense\nRun \`${command} --help\` to list commands.`)
    expect(text).not.toContain('Common Commands:')
  })

  it('keeps the did-you-mean suggestion for a mistyped topic', () => {
    const specs: CommandSpec[] = [
      {
        path: ['status'],
        summary: 'Show the local Orca status',
        usage: 'orca status [--json]',
        allowedFlags: ['json']
      }
    ]

    const text = printed(() => printHelp(specs, ['stat']))

    expect(text).toContain('Unknown command: stat')
    expect(text).toContain(`Did you mean: ${resolveInvokedCliCommand()} status`)
    expect(text).not.toContain('Common Commands:')
  })
})
