import { describe, expect, it } from 'vitest'
import { assertValidBotHomeModeAgent, resolveBotCreateDefaults } from './bot-new-record'

describe('a UI Home on a CLI-only agent', () => {
  it('is refused, since the agent has no native chat to open', () => {
    expect(() => assertValidBotHomeModeAgent('ui', 'aider')).toThrow(
      'aider supports CLI mode only and cannot open a UI Home chat.'
    )
  })

  it('is fine as a CLI Home, and native-chat agents take either', () => {
    expect(() => assertValidBotHomeModeAgent('cli', 'aider')).not.toThrow()
    expect(() => assertValidBotHomeModeAgent('ui', 'claude')).not.toThrow()
    expect(() => assertValidBotHomeModeAgent('cli', 'claude')).not.toThrow()
  })

  it('is refused at create when asked for explicitly', () => {
    expect(() =>
      resolveBotCreateDefaults({ name: 'Helper', agent: 'aider', homeMode: 'ui' }, null)
    ).toThrow('aider supports CLI mode only')
  })

  it('becomes a CLI Home when the agent is picked without a mode', () => {
    const resolved = resolveBotCreateDefaults({ name: 'Helper', agent: 'aider' }, null)

    expect(resolved.agent).toBe('aider')
    expect(resolved.homeMode).toBe('cli')
  })

  it("becomes a CLI Home when a UI bot's offer card proposes a CLI-only agent", () => {
    const resolved = resolveBotCreateDefaults({ name: 'Helper', agent: 'aider' }, null, undefined, {
      offerDefaultHomeMode: 'ui'
    })

    expect(resolved.homeMode).toBe('cli')
  })
})
