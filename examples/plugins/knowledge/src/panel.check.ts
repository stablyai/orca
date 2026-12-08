import { defineCheck } from 'orca/testing'

const bot = { id: 'seeded-garden-bot', name: 'Garden bot' }
const binding = {
  botId: bot.id,
  vaultId: '123e4567-e89b-42d3-a456-426614174000',
  folder: '/seeded/knowledge',
  state: 'ready',
  revision: 1,
  writesEnabled: true
}
const records = {
  records: [
    {
      id: 'garden-project',
      title: 'Community garden',
      path: 'projects/community-garden.md',
      revision: 1,
      hash: '0123456789abcdef',
      kind: 'page',
      type: 'project'
    },
    {
      id: 'garden-season',
      title: 'Season planning',
      path: 'wiki/planning/season.md',
      revision: 1,
      hash: '0123456789abcdef',
      kind: 'page',
      type: 'analysis'
    },
    {
      id: 'garden-preference',
      title: 'The Seedling demo uses short answers',
      path: 'claims/0702c39a-379c-4907-bac3-0f242960fc1e.md',
      revision: 1,
      hash: '0123456789abcdef',
      kind: 'claim',
      type: 'preference'
    }
  ],
  total: 3,
  nextOffset: null,
  snapshot: '0'.repeat(64),
  coverage: { complete: true }
}

export default defineCheck({
  'no bot selected': { results: { 'knowledge.context': { bot: null, binding: null } } },
  'folder not configured': { results: { 'knowledge.context': { bot, binding: null } } },
  'configured folder': {
    results: { 'knowledge.context': { bot, binding }, 'knowledge.query': records }
  },
  'configure folder': {
    persisted: { plugin: {}, workspace: { section: 'configure' } },
    results: { 'knowledge.context': { bot, binding: { ...binding, state: 'unavailable' } } }
  }
})
