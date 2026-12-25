import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { useMoreModelsShown } from './use-more-models-shown'

it('opens for a running legacy fallback and respects collapse until reset', async () => {
  let more!: ReturnType<typeof useMoreModelsShown>
  function Probe() {
    more = useMoreModelsShown({
      id: 'model',
      label: 'Model',
      kind: {
        type: 'select',
        currentValue: 'claude-fable-5-2',
        choices: [
          { value: 'claude-fable-5-2', label: 'Fable 5.2' },
          { value: 'claude-opus-5-5', label: 'Opus 5.5', legacy: true }
        ]
      },
      fallbackModel: 'claude-opus-5-5',
      valueSource: 'applied',
      transport: 'agent-session',
      settable: true
    })
    return null
  }
  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(<Probe />)
  })
  try {
    expect(more.shown).toBe(true)
    await act(more.onToggle)
    expect(more.shown).toBe(false)
    await act(more.reset)
    expect(more.shown).toBe(true)
  } finally {
    await act(() => renderer.unmount())
  }
})
