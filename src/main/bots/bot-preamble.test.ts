import { expect, it } from 'vitest'
import { botRulesSections, BOT_ORCA_CLI } from './bot-preamble'

function navigationGuidance(): string {
  const { tools } = botRulesSections('codex')
  return tools.split('\n').find((line) => line.includes('take me to')) ?? ''
}

it('tells a bot how to guide the owner without claiming to control their screen', () => {
  const guidance = navigationGuidance()
  expect(guidance).toContain('tell them which computer and workspace to open')
  expect(guidance).toContain('with the agent or tab name if you know it')
  expect(guidance).toContain(
    // terminal switch is the canonical name of terminal focus; both reach the same window fallback.
    `Never claim you opened something on their screen, and do not use \`${BOT_ORCA_CLI} worktree activate\`, \`${BOT_ORCA_CLI} terminal switch\` or \`${BOT_ORCA_CLI} terminal focus\` for this:`
  )
  expect(guidance).toContain(
    'they only request a change in an Orca window that may not be the one your owner is looking at.'
  )
  expect(botRulesSections('codex').tools).not.toContain('ORCA ')
})

it('asks which computer when the recent list does not show the workspace, instead of promising coverage', () => {
  const guidance = navigationGuidance()
  // --since drops archived and long-idle rows, plain ps does not cover every paired server and
  // truncates, so no single lookup is promised to find every workspace.
  expect(guidance).toContain(
    'if it is not listed, say you could not find it among recent workspaces and ask which computer it is on.'
  )
  expect(guidance).not.toContain('lists every workspace')
  expect(guidance).not.toContain('`scope:`')
})
