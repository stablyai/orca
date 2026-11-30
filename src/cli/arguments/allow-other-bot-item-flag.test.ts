import { describe, expect, it } from 'vitest'
import { parseArgs } from './args'

describe('--allow-other-bot-item', () => {
  it('takes no value, so the ref after it stays a ref', () => {
    const { flags, commandPath } = parseArgs([
      'bot',
      'item',
      'link',
      '5',
      '--allow-other-bot-item',
      'dispatch:a',
      'https://e.test/x'
    ])
    expect(flags.get('allow-other-bot-item')).toBe(true)
    expect(commandPath).toEqual(['bot', 'item', 'link', '5', 'dispatch:a', 'https://e.test/x'])
  })
})
