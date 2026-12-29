import { expect, it } from 'vitest'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { pickForCopy, selectComposerAgent } from './composer-agent-selection'

const entry: AgentPickerEntry = {
  agent: 'claude',
  label: 'Claude',
  rows: [{ kind: 'cli', agent: 'claude', executionHostId: 'local', chat: true }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'chat',
  terminal: {},
  structured: { model: 'opus', options: { effort: 'high' } },
  catalog: { origin: 'unknown' },
  arguments: '--add-dir /base-only'
}
const target = { projectId: 'one', hostId: 'local' }

it('restores the saved effort when switching from a copy back to the base chat model', () => {
  const draft = { agent: 'claude', surface: 'chat', choices: { model: 'opus' } } as const
  const pick = { agent: entry.agent, target, draft }
  const base = selectComposerAgent(pick, entry)
  const copy = pickForCopy(base, { ...pick, agentCopy: 'claude.work' })
  const copied = copy.pick?.launch?.launchInputs
  expect(copied?.chatSessionOptions ?? copied?.sessionOptions).toEqual({ model: 'opus' })
  const restored = pickForCopy(copy, { ...pick, agentCopy: null })
  const inputs = restored.pick?.launch?.launchInputs
  expect(inputs?.chatSessionOptions ?? inputs?.sessionOptions).toEqual({
    model: 'opus',
    effort: 'high'
  })
  expect(restored.pick).not.toHaveProperty('entry')
})

it('restores saved terminal arguments when the model was picked with a copy selected', () => {
  const draft = { agent: 'claude', surface: 'terminal', choices: { model: 'opus' } } as const
  const pick = { agent: entry.agent, target, draft }
  const copy = selectComposerAgent({ ...pick, agentCopy: 'claude.work' }, entry)
  expect(copy.pick?.launch?.legacyLaunchInputs?.agentArgs).toBeUndefined()
  const restored = pickForCopy(copy, { ...pick, agentCopy: null })
  expect(restored.pick?.launch?.legacyLaunchInputs?.agentArgs).toBe('--add-dir /base-only')
})
