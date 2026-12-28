import { Bot } from 'lucide-react'
import { expect, it } from 'vitest'
import { buildCmdJSettingsResults, rankCmdJMiddleResults } from './palette-results'

it('lists a page found only by keywords of its settings, after every direct match', () => {
  const settingsResults = buildCmdJSettingsResults([
    {
      id: 'agents',
      title: 'Agents',
      description: '',
      icon: Bot,
      group: 'general',
      searchEntries: [
        { title: 'Detected agents', keywords: ['yolo'] },
        { title: 'Reset yolo', targetSectionId: 'agents-reset' },
        { title: 'Agent permissions', keywords: ['yolo'], targetSectionId: 'agents-permissions' }
      ]
    }
  ])
  const rows = rankCmdJMiddleResults({ query: 'yolo', settingsResults, actionResults: [] })

  expect(rows.map(({ id, qualityClass }) => [id, qualityClass])).toEqual([
    ['settings:agents:agents-permissions', 'exact-intent'],
    ['settings:agents:agents-reset', 'partial-evidence'],
    ['settings:agents', 'fuzzy-evidence']
  ])
})
