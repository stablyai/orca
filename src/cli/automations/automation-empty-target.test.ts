import { describe, expect, it } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { RuntimeClient } from '../runtime/client'
import { getExplicitTarget } from './automation-target-flags'

const parseFlags = (argv: string[]) => {
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  return normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed).flags
}

describe('automations target flags: an explicit empty selector must fail', () => {
  // An unset variable (`--workspace "$W"`) arrives as an empty string, not a valueless flag.
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')

  it('rejects an empty --workspace instead of falling back to the caller workspace', async () => {
    const flags = parseFlags(['automations', 'create', '--workspace', ''])
    await expect(getExplicitTarget(flags, '/unused', client)).rejects.toThrow(
      'Missing value for --workspace'
    )
  })

  it('rejects an empty --repo instead of dropping the target', async () => {
    const flags = parseFlags(['automations', 'create', '--repo', ''])
    await expect(getExplicitTarget(flags, '/unused', client)).rejects.toThrow(
      'Missing value for --repo'
    )
  })
})
