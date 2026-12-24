import { expect, it } from 'vitest'
import { applyProjectRecordUpdates, buildStandaloneProjectRecord } from './project-record-mutations'

it('preserves concurrently added secret declarations when setting or clearing the new-tab agent', () => {
  const project = buildStandaloneProjectRecord([], { displayName: 'API' }, 1)
  const declarations = [{ name: 'SERVICE_TOKEN', required: true }]
  applyProjectRecordUpdates(
    project,
    { config: { agentDefaults: { model: 'custom-model' }, secretDeclarations: declarations } },
    () => {},
    2
  )
  for (const newTabAgent of ['codex', null]) {
    applyProjectRecordUpdates(project, { newTabAgent }, () => {}, 3)
    expect(project.config).toEqual({
      agentDefaults: { model: 'custom-model', ...(newTabAgent ? { newTabAgent } : {}) },
      secretDeclarations: declarations
    })
  }
})
