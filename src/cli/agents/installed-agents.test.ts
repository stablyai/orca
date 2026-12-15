import { expect, it } from 'vitest'
import { enabledInstalledAgents } from './installed-agents'

it('exposes only public Sakana health fields from a workspace host', () => {
  const sakana = {
    id: 'other',
    version: '0.2.1',
    acp: true,
    credentialsConfigured: false,
    diagnostics: 'host-only'
  }
  const rows = enabledInstalledAgents({
    agents: ['sakana', 'goose', 'pi'],
    sakana,
    settings: { defaultTuiAgent: 'sakana', disabledTuiAgents: ['goose'] }
  })
  expect(rows).toEqual([
    {
      id: 'sakana',
      name: 'Sakana Code',
      default: true,
      version: '0.2.1',
      acp: true,
      credentialsConfigured: false
    },
    { id: 'pi', name: 'Pi', default: false }
  ])
})
