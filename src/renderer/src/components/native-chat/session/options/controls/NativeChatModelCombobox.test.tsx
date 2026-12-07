// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'

afterEach(cleanup)

const choices = [
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' }
]

function renderPicker(modelIsThisChatOnly: boolean) {
  const onSelect = vi.fn()
  render(
    <NativeChatModelCombobox
      choices={choices}
      currentValue="sonnet"
      readOnly={false}
      readOnlyReason={null}
      busy={false}
      onSelect={onSelect}
      setsThisChatOnly
      modelIsThisChatOnly={modelIsThisChatOnly}
    />
  )
  return { onSelect, current: screen.getByText('Sonnet') }
}

it('makes a this-chat-only model the new-chat model on a plain pick of it', () => {
  const { onSelect, current } = renderPicker(true)
  fireEvent.click(current)
  expect(onSelect).toHaveBeenCalledWith('sonnet', { thisChatOnly: false })
})
