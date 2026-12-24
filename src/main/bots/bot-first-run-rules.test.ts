import { expect, it } from 'vitest'
import { stripAntigravityOrcaContextPrefix } from '../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { botFirstRunRules } from './bot-preamble'

it("ends the first-run rules where the owner's words begin", () => {
  for (const rules of [botFirstRunRules(true), botFirstRunRules(false)]) {
    expect(stripAntigravityOrcaContextPrefix(`${rules}\n\nFix the login bug`)).toBe(
      'Fix the login bug'
    )
  }
})
