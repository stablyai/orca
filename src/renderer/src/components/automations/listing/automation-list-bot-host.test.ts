import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeAutomationListRow, makeBot, makeBotAutomation } from '../automations-page-fixtures'
import { withBotCopyNames } from './automation-list-bot-host'
import { buildAutomationSearchFields } from './automation-list-search-rows'

it('indexes the inherited copy only on its own computer and only while it exists', () => {
  const bot = makeBot({ agent: 'codex', agentCopy: 'codex.blue' })
  const copies = [{ id: 'codex.blue', agent: 'codex' as const, name: 'Blue' }]
  const automation = makeBotAutomation({}, { agentId: 'codex' })
  const row = makeAutomationListRow({ automation })
  const remote = makeAutomationListRow({
    automation,
    catalogRef: {
      authority: { kind: 'runtime', environmentId: 'other' },
      selector: { kind: 'self' }
    }
  })
  const own = makeAutomationListRow({
    automation: makeBotAutomation({ agentSetup: { agent: 'codex' } }, { agentId: 'codex' })
  })
  const labels = (saved: typeof copies) =>
    withBotCopyNames(
      [row, remote, own],
      [bot, stampBotHost('runtime:other', bot)],
      null,
      saved
    ).map((entry) => buildAutomationSearchFields(entry, { repoMap: new Map() }).agent)
  expect(labels(copies)).toEqual(['Blue', 'Codex', 'Codex'])
  expect(labels([])).toEqual(['Codex', 'Codex', 'Codex'])
})
