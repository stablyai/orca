import { describe, expect, it } from 'vitest'
import type { BotAgentSkillsFolder } from '../../../../../shared/bots/bot-package'
import { loadedByLabel } from './bot-skill-loader-label'

const cases: [BotAgentSkillsFolder[] | undefined, string | undefined][] = [
  [undefined, undefined],
  [[], 'No agent loads it'],
  [['claude'], 'Claude only'],
  [['agents'], 'Not for Claude or Gajae Code'],
  [['gajae-code'], 'Gajae Code'],
  [['claude', 'agents'], 'Not for Gajae Code'],
  [['claude', 'gajae-code'], 'Claude · Gajae Code'],
  [['agents', 'gajae-code'], 'Not for Claude'],
  [['claude', 'agents', 'gajae-code'], undefined]
]

describe('bot skill loader label', () => {
  it.each(cases)('labels the loader coverage for %j', (loaders, expected) => {
    expect(loadedByLabel(loaders, (_key, fallback) => fallback)).toBe(expected)
  })
})
