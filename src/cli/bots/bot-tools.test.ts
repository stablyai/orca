import { describe, expect, it } from 'vitest'
import { formatBotTools } from './bot-tools'

describe('orca bot tools', () => {
  it('lists the tools any agent inherits, under that agent’s name', () => {
    const text = formatBotTools({ agent: 'opencode', own: [], inherited: [{ name: 'linear' }] })

    expect(text.split('\n')).toContain('1 more from your OpenCode: linear')
  })
})
