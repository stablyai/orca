// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { buildBotActivity } from '../../../../../shared/bots/bot-activity-model'
import { BotActivityViewSchema } from '../../../../../shared/bots/bot-activity-schema'
import { botAutomationCardRows, botAutomationCardView } from '../../bots/bot-automation-card'
import { makeAutomation, makeBot, makeBotAutomation } from '../automations-page-fixtures'
import { groupAutomationListItemsByProject } from './automation-list-groups'
import { useAutomationProjectGroupFolds } from './use-automation-project-group-folds'

it('keeps the sorted order within projects and separates unassigned rows from any real ID', () => {
  const groups = groupAutomationListItemsByProject(
    ['unassigned', 'first', 'other', 'last'],
    (row) =>
      row === 'unassigned' ? null : { id: row === 'other' ? '__ungrouped__' : 'p', label: 'Same' }
  )
  expect(groups.map((group) => group.items)).toEqual([['first', 'last'], ['other'], ['unassigned']])
  expect(new Set(groups.map((group) => group.id)).size).toBe(3)
})

it('keeps each project reachable when the first project exceeds the bot preview limit', () => {
  const bot = makeBot({ projectId: 'beta' })
  const activity = buildBotActivity({
    bot,
    sessions: [],
    links: [],
    workers: [],
    automations: [
      ...Array.from({ length: 9 }, (_, n) => makeAutomation({ id: `a${n}`, projectId: 'alpha' })),
      makeBotAutomation({}, { id: 'b0' }),
      makeBotAutomation({}, { id: 'b1' }),
      makeAutomation({ id: 'unknown', projectId: '', once: { by: 10 } })
    ],
    runs: [],
    sessionStatus: () => null
  })
  const { automations } = BotActivityViewSchema.parse(activity)
  expect(automations.map((row) => row.automation.projectId)).toEqual([
    ...Array(9).fill('alpha'),
    'beta',
    'beta'
  ])
  expect(activity.waits[0]?.automation.projectId).toBeUndefined()
  const view = botAutomationCardView(botAutomationCardRows(bot, activity, 0))
  expect(view.listed).toBe(11)
  expect(
    view.shown.flatMap((row) => (row.kind === 'automation' ? [row.row.automation.id] : []))
  ).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'b0', 'b1'])
})

it('restores a project fold from localStorage', () => {
  window.localStorage.clear()
  const groups = [{ id: 'alpha' }, { id: '' }]
  const first = renderHook(() => useAutomationProjectGroupFolds(groups))
  act(() => first.result.current.toggle('alpha'))
  expect(
    JSON.parse(window.localStorage.getItem('orca.automations.projectGroupFolds') ?? '[]')
  ).toEqual(['alpha'])
  first.unmount()

  const second = renderHook(() => useAutomationProjectGroupFolds(groups))
  expect(second.result.current.collapsedIds.has('alpha')).toBe(true)
  second.unmount()
})
