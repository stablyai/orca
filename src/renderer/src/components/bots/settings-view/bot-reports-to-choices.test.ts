import { describe, expect, it } from 'vitest'
import {
  REPORTS_TO_OWNER,
  REPORTS_TO_UNUSABLE,
  reportsToChoices,
  reportsToPicked
} from './bot-reports-to-choices'

describe('reportsToChoices', () => {
  it('never reads a bot id as the owner or as no choice, and shows a saved line to it as that bot', () => {
    for (const id of [REPORTS_TO_OWNER, '__owner__', 'bot:', `bot:${REPORTS_TO_OWNER}`]) {
      const manager = { id }
      const report = { id: 'report', reportsTo: id }
      const { stored, choices } = reportsToChoices([manager, report], report)

      expect(choices).toEqual([{ bot: manager, value: stored, pickable: true }])
      expect([REPORTS_TO_OWNER, REPORTS_TO_UNUSABLE]).not.toContain(stored)
      expect(reportsToPicked(stored)).toBe(id)
    }
    expect(reportsToPicked(REPORTS_TO_OWNER)).toBeNull()
  })

  it('does not offer a bot whose id bots.update refuses as a manager', () => {
    const longest = { id: 'a'.repeat(256) }
    const bot = { id: 'bot' }
    const bots = [{ id: 'b'.repeat(257) }, { id: '' }, longest, bot]

    expect(reportsToChoices(bots, bot).choices.map((choice) => choice.bot)).toEqual([longest])
  })
})
