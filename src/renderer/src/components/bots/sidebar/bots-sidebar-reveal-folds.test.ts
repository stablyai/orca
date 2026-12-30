import { describe, expect, it } from 'vitest'
import {
  botRevealSourceTarget,
  preservesBotFoldsOnReveal
} from './bots-sidebar-reveal-folds'

describe('preservesBotFoldsOnReveal', () => {
  it('keeps folds for a passive activation reveal without a keyboard bot', () => {
    expect(preservesBotFoldsOnReveal({ highlight: false, target: {} })).toBe(true)
  })

  it('keeps folds for a keyboard bot reveal', () => {
    expect(
      preservesBotFoldsOnReveal({
        highlight: true,
        target: { keyboardBotEntryKey: 'bot:1' }
      })
    ).toBe(true)
  })

  it('does not preserve folds for an explicit reveal', () => {
    expect(preservesBotFoldsOnReveal({ highlight: true, target: {} })).toBe(false)
    expect(preservesBotFoldsOnReveal(undefined)).toBe(false)
  })
})

describe('botRevealSourceTarget', () => {
  it('keeps the original chat identity for a passive reveal whose plan is row-only', () => {
    const target = { entryKey: 'bot:1', chatId: 'chat:1' }
    const planned = { entryKey: 'bot:1', chatId: undefined }
    expect(
      botRevealSourceTarget({ highlight: false, target: {} }, target, planned)
    ).toBe(target)
  })

  it('keeps the original identity for a keyboard bot reveal and uses the plan for explicit reveals', () => {
    const target = { entryKey: 'bot:1', chatId: 'chat:1' }
    const planned = { entryKey: 'bot:1', chatId: undefined }
    expect(
      botRevealSourceTarget(
        { highlight: true, target: { keyboardBotEntryKey: 'bot:1' } },
        target,
        planned
      )
    ).toBe(target)
    expect(botRevealSourceTarget({ highlight: true, target: {} }, target, planned)).toBe(planned)
  })
})
