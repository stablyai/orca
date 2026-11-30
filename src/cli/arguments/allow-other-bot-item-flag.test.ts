import { describe, expect, it } from 'vitest'
import { formatCommandHelp } from '../discovery/help'
import { BOT_ITEM_COMMAND_SPECS } from '../specs/bot-items'
import { ORCHESTRATION_COMMAND_SPECS } from '../specs/orchestration'
import { ORCHESTRATION_WORKER_COMMAND_SPECS } from '../specs/orchestration-worker-specs'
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

  it.each(['bot item link', 'orchestration worker-start', 'orchestration send'])(
    'is named in the options of %s --help',
    (command) => {
      const specs = [
        ...BOT_ITEM_COMMAND_SPECS,
        ...ORCHESTRATION_COMMAND_SPECS,
        ...ORCHESTRATION_WORKER_COMMAND_SPECS
      ]
      const spec = specs.find((entry) => entry.path.join(' ') === command)!
      expect(formatCommandHelp(spec)).toMatch(/^\s+--allow-other-bot-item \S/m)
    }
  )
})
