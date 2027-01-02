import { expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from './agent-launch-picker'
import { agentPickerFreshLaunchInputs } from './agent-launch-picker'
import { acceptAgentPickerArguments } from './agent-launch-picker-edits'
import { agentPickerCatalogAuthoritative } from './agent-launch-picker-authority'
import { agentDefaultLaunchModel } from '../../agent-session/options/selection/agent-default-model-consent'

function gjcEntry(
  catalogRead: AgentPickerEntry['catalogRead'],
  catalog: AgentPickerEntry['catalog'],
  worktreeId = 'repo::/wt-1'
): AgentPickerEntry {
  return {
    agent: 'gajae-code',
    label: 'Gajae Code',
    rows: [{ kind: 'chat', agent: 'gajae-code' }],
    surfaces: ['chat', 'terminal'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    ownerKey: `local:${worktreeId}`,
    worktreeId,
    catalogRead,
    catalog
  }
}

const SETTLED_CATALOG: AgentPickerEntry['catalog'] = {
  origin: 'probe',
  fetchedAt: 1,
  listingNamesConfiguredModel: false,
  models: [
    {
      id: 'fixture/plain-fixture',
      label: 'Plain Fixture',
      isDefault: false,
      savesAgentDefault: true,
      efforts: []
    }
  ]
}

it('accepts typed GJC --model Arguments once and projects the same model to launch and consent', () => {
  const entry = gjcEntry('settled', SETTLED_CATALOG)
  const draft: AgentPickerDraft = {
    agent: 'gajae-code',
    surface: 'chat',
    choices: {},
    pendingArguments: '--model fixture/plain-fixture'
  }
  const accepted = acceptAgentPickerArguments(entry, draft)
  expect(accepted.pendingArguments).toBeUndefined()
  expect(accepted.choices.model).toBe('fixture/plain-fixture')
  expect(accepted.acceptedEdits?.arguments).toBe('--model fixture/plain-fixture')
  const launchOptions = agentPickerFreshLaunchInputs(
    accepted,
    { surface: 'chat', executionHostId: undefined },
    entry
  )
  const options = launchOptions.chatSessionOptions ?? launchOptions.sessionOptions
  expect(options?.model).toBe('fixture/plain-fixture')
  expect(agentDefaultLaunchModel(entry.catalog, options, 'gajae-code')?.id).toBe(
    'fixture/plain-fixture'
  )
  expect(agentPickerCatalogAuthoritative(entry)).toBe(true)
  expect(acceptAgentPickerArguments(entry, accepted)).toBe(accepted)
})

it('classifies GJC Arguments while the catalog is pending or unavailable', () => {
  const entry = gjcEntry('pending', { origin: 'unknown' })
  const draft: AgentPickerDraft = {
    agent: 'gajae-code',
    surface: 'chat',
    choices: {},
    pendingArguments: '--model fixture/plain-fixture'
  }
  const accepted = acceptAgentPickerArguments(entry, draft)
  expect(accepted.choices.model).toBe('fixture/plain-fixture')
  const launchOptions = agentPickerFreshLaunchInputs(
    accepted,
    { surface: 'chat', executionHostId: undefined },
    entry
  )
  const options = launchOptions.chatSessionOptions ?? launchOptions.sessionOptions
  expect(agentDefaultLaunchModel(entry.catalog, options, 'gajae-code')).toMatchObject({
    id: 'fixture/plain-fixture',
    label: 'fixture/plain-fixture'
  })
  expect(agentPickerCatalogAuthoritative(entry)).toBe(false)

  const preset = acceptAgentPickerArguments(gjcEntry('failed', { origin: 'unknown' }), {
    agent: 'gajae-code',
    surface: 'chat',
    choices: {},
    pendingArguments: '--mpreset fixture-preset'
  })
  const presetModel = preset.choices.model ?? ''
  expect(presetModel).toBe('gajae-code/fixture-preset')
  expect(agentDefaultLaunchModel(undefined, { model: presetModel }, 'gajae-code')).toBeUndefined()
})
