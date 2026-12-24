import { expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'

it('passes flag-like Polytoken prompts as a single literal value', () => {
  const plan = buildAgentStartupPlan({
    agent: 'polytoken',
    prompt: '--help $(date)',
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix'
  })
  expect(plan?.launchCommand).toBe("polytoken new --prompt='--help $(date)'")
  expect(plan?.followupPrompt).toBeNull()
})
