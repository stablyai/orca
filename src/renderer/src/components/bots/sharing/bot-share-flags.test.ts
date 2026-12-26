import { describe, expect, it } from 'vitest'
import {
  botShareFlagSpot,
  type BotShareFlagSource
} from '../../../../../shared/bots/sharing/bot-share-flag-spots'
import { botShareFlagPage } from './bot-share-flags'
import { reviewFlagPage } from './bot-share-review-parts'

const candidate: BotShareFlagSource = {
  automationIds: { schedules: [], eventSuggestions: [] },
  bot: { tools: [], schedules: [], eventSuggestions: [] },
  available: { skills: [{ name: 'deploy', homePath: 'skills/deploy' }] }
}

describe('botShareFlagPage', () => {
  it('opens setup note for a setup-note flag and maps it to accounts in review', () => {
    const spot = botShareFlagSpot(
      { where: 'bot.json#setupNote', line: 1, kind: 'pipe-to-shell' },
      candidate
    )

    const sharePage = botShareFlagPage(spot)
    expect(sharePage).toEqual({ kind: 'list', list: 'note' })
    expect(reviewFlagPage(sharePage)).toEqual({ kind: 'list', list: 'accounts' })
  })

  it('keeps part-backed flags on their part page and returns null for other fields', () => {
    const skillSpot = botShareFlagSpot(
      { where: 'skills/deploy/SKILL.md', line: 2, kind: 'sudo' },
      candidate
    )
    const shareSkillPage = botShareFlagPage(skillSpot)
    expect(shareSkillPage).toEqual({
      kind: 'part',
      part: 'skill:deploy',
      title: 'deploy › SKILL.md',
      showNames: true
    })
    expect(reviewFlagPage(shareSkillPage)).toEqual({
      kind: 'part',
      part: 'skill:deploy',
      title: 'deploy',
      showNames: true
    })

    const unknownSpot = botShareFlagSpot(
      { where: 'bot.json#purpose', line: 1, kind: 'hidden-unicode' },
      candidate
    )
    expect(botShareFlagPage(unknownSpot)).toBeNull()
  })
})
