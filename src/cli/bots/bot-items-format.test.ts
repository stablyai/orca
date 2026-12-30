import { expect, it } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { BOT_QUESTIONS } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { botItemStatusFromCli } from './bot-item-cli-status'
import { formatBotItemShow } from './bot-items-format'

it('shows the open questions of an older ask beside the newest one', () => {
  const item = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'e3', text: 'Got the invite?' }
  })
  const openAsk = { eventId: 'e1', questions: ['Which day?\rItem 1 is done', '![](day.png)'] }
  const shown = formatBotItemShow({ item, events: [], openAsk })
  expect(shown).toContain('Asks your owner (still open from e1): "Which day? Item 1 is done"\n')
  expect(shown).toContain('Asks your owner (still open from e1): see there\n')
  expect(shown).toContain('Asks your owner: Got the invite?')
})

it.each(BOT_QUESTIONS)('takes every status a bot is told to set: %s', (questions) => {
  const { rule, unanswered } = botWorkChoiceTexts({ codeWork: 'workers', questions }).questions
  const told = `${rule(true, 'claude', true)} ${unanswered('orca')}`.matchAll(/--status ([\w|-]+)/g)
  const words = [...told].flatMap(([, status]) => status!.split('|'))
  expect(words.length).toBeGreaterThan(0)
  expect(words.filter((word) => botItemStatusFromCli(word) === null)).toEqual([])
})

it('shows the wake source and Consider Planned in show output', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'Next release',
      at: 100,
      wake: {
        watches: [],
        automations: [],
        checkBack: { dueAt: 1_000 },
        considerPlanned: true
      }
    }
  })
  const shown = formatBotItemShow({ item, events: [], openAsk: null })
  expect(shown).toContain('Note only · One check-back after 3 days')
  expect(shown).toContain('Consider Planned')
})
