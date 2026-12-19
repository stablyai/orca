// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { TextInput } from 'react-native'
import { expect, it, vi } from 'vitest'
import type { MobileTextInputHandle } from '../../../platform/text-input/text-input-handle'
import { useLiveInputImeLearning } from './use-live-input-ime-learning'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return {
    useFocusEffect: (callback: () => void | (() => void)) => useEffect(callback, [callback])
  }
})

it('preserves an active Japanese composition, then allows the IME setting to change', () => {
  const capability = document.createElement('meta')
  capability.name = 'orca-live-input-ime-learning'
  capability.content = '1'
  document.head.append(capability)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  function Fixture() {
    const input = useRef<MobileTextInputHandle>(null)
    const learning = useLiveInputImeLearning({ input, scope: 'terminal' })
    return (
      <>
        <TextInput ref={input} />
        <button
          aria-pressed={learning.requested}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => learning.toggle(() => input.current?.blur())}
        />
      </>
    )
  }

  try {
    act(() => root.render(<Fixture />))
    const input = container.querySelector('input')
    const toggle = container.querySelector('button')
    if (!input || !toggle) {
      throw new Error('live input fixture did not render')
    }
    act(() => {
      input.focus()
      input.value = 'にほん'
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('にほん')

    act(() => {
      input.value = '日本'
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
    })
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe('日本')
  } finally {
    act(() => root.unmount())
    container.remove()
    capability.remove()
  }
})
