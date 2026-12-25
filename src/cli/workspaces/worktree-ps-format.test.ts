import { describe, expect, it } from 'vitest'
import { formatWorktreePs } from './worktree-ps-format'

const emptyResult = { worktrees: [], totalCount: 0, truncated: false }
const scope = 'scope: unverifiable — this host does not report which hosts it lists'

describe('formatWorktreePs', () => {
  it('shows other bots when no worktrees match', () => {
    const output = formatWorktreePs(emptyResult, Date.now(), [
      {
        id: 'bot-1',
        name: 'helper',
        agent: 'claude',
        paused: false,
        specialty: 'reviews',
        linked: []
      }
    ])

    expect(output.startsWith('No worktrees found.\n\nOther bots')).toBe(true)
    expect(output).toContain('helper')
    expect(output.indexOf('Other bots')).toBeLessThan(output.indexOf(scope))
    expect(output.endsWith(`\n\n${scope}`)).toBe(true)
  })

  it('keeps the previous output when there are no other bots', () => {
    expect(formatWorktreePs(emptyResult, Date.now(), [])).toBe(`No worktrees found.\n${scope}`)
  })
})
