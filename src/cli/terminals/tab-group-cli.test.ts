import { describe, expect, it } from 'vitest'
import { setGroupCommand } from './tab-group-cli'

describe('set-group retry command', () => {
  it('reaches the host the create reached and keeps the group name whole', () => {
    const flags = new Map<string, string | boolean>([['environment', 'dev box']])
    const retry = setGroupCommand(flags, { terminal: 'term_1' }, 'Build "QA"')
    expect(retry).toMatch(
      / terminal set-group --terminal term_1 --group 'Build "QA"' --environment 'dev box'$/
    )
    expect(setGroupCommand(new Map(), { sessionId: 's-1' }, 'Docs')).toMatch(
      / chat set-group --session s-1 --group Docs$/
    )
  })
})
