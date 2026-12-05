import { expect, it, vi } from 'vitest'
import type * as catalog from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { agentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { opensOnSessionList } from './native-chat-harness-switcher-opening'

vi.mock(
  '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog',
  async (actual) => {
    const real = await actual<typeof catalog>()
    return { ...real, agentPickerModels: vi.fn(real.agentPickerModels) }
  }
)

it("projects a kept agent's catalog once, not on every switcher render", () => {
  const entry: AgentPickerEntry = {
    agent: 'codex',
    label: 'Codex',
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: Array.from({ length: 1000 }, (_, i) => ({
        id: `m-${i}`,
        label: `M ${i}`,
        isDefault: false,
        efforts: []
      }))
    },
    catalogRead: 'settled'
  }
  for (let render = 0; render < 5; render += 1) {
    expect(opensOnSessionList(false, entry)).toBe(false)
  }
  // Perf contract from #56391: typing re-renders the switcher, which must not re-project the catalog.
  expect(vi.mocked(agentPickerModels).mock.calls.length).toBe(1)
})
