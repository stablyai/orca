import { describe, expect, it } from 'vitest'
import { ROOT_HELP_TEXT_SECONDARY } from './root-help-text-secondary'

describe('ROOT_HELP_TEXT_SECONDARY account commands', () => {
  it('matches the account command providers and selectors', () => {
    expect(ROOT_HELP_TEXT_SECONDARY).toContain(
      '  orca account add [--agent claude|codex|opencode|devin] [--label <name>] [--integration <id>] [--method <id>] [--answer <key=value>]... [--json]'
    )
    expect(ROOT_HELP_TEXT_SECONDARY).toContain(
      '  orca account list [--agent claude|codex|opencode|devin|antigravity] [--json]'
    )
    expect(ROOT_HELP_TEXT_SECONDARY).toContain(
      '  orca account select --agent claude|codex|opencode|devin|antigravity --account <id|email|label|system> [--json]'
    )
  })
})
