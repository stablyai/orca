// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentCommandOverrideInput } from './AgentLaunchDefaultsEditor'
import { AgentSessionSourceHomeInput } from './codex-session-source-home-control'

afterEach(cleanup)

type FieldProps = { saved: string; onSave: (value: string) => void }

const fields = [
  {
    name: 'Command',
    Field: ({ saved, onSave }: FieldProps) => (
      <AgentCommandOverrideInput
        key={saved || 'claude'}
        defaultCmd="claude"
        cmdOverride={saved || undefined}
        onSaveOverride={onSave}
      />
    )
  },
  {
    name: 'Import Codex conversations from',
    Field: ({ saved, onSave }: FieldProps) => (
      <AgentSessionSourceHomeInput
        key={saved}
        runtimeLabel="~/.codex"
        value={saved}
        onSave={onSave}
      />
    )
  }
]

describe.each(fields)('$name writes', ({ name, Field }) => {
  function mount(initial: string): string[] {
    const writes: string[] = []
    function Parent(): React.JSX.Element {
      const [saved, setSaved] = useState(initial)
      return (
        <Field
          saved={saved}
          onSave={(value) => {
            writes.push(value)
            setSaved(value)
          }}
        />
      )
    }
    render(
      <TooltipProvider>
        <Parent />
      </TooltipProvider>
    )
    return writes
  }
  const input = (): HTMLElement => screen.getByRole('textbox', { name })
  const type = (value: string): void => {
    act(() => input().focus())
    fireEvent.change(input(), { target: { value } })
  }
  const reset = (): void => {
    fireEvent.click(screen.getByRole('button', { name: `Reset ${name} to default` }))
  }

  it('clears once when an unsaved value is reset and the field is left', () => {
    const writes = mount('')
    type('/custom')
    reset()
    act(() => input().blur())
    expect(writes).toEqual([''])
  })

  it('clears a saved value once', () => {
    const writes = mount('/custom')
    reset()
    act(() => input().focus())
    act(() => input().blur())
    expect(writes).toEqual([''])
  })

  it('saves once on Enter', () => {
    const writes = mount('')
    type('/custom')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(writes).toEqual(['/custom'])
  })
})
