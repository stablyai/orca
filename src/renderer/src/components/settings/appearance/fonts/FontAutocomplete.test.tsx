// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FontAutocomplete } from './FontAutocomplete'

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  cleanup()
})

function Harness({
  commitMode,
  onChange
}: {
  commitMode?: 'change' | 'blur'
  onChange: (value: string) => void
}): React.JSX.Element {
  const [value, setValue] = useState('Menlo')
  return (
    <FontAutocomplete
      value={value}
      suggestions={['Menlo', 'Monaco']}
      commitMode={commitMode}
      onChange={(next) => {
        onChange(next)
        setValue(next)
      }}
    />
  )
}

function clickClear(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Clear font selection' }))
}

describe('FontAutocomplete clear button', () => {
  it('commits an empty value immediately in change mode', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const input = screen.getByRole('combobox') as HTMLInputElement

    clickClear()

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('')
    expect(input.value).toBe('')
  })

  it('defers committing an empty value until blur in blur mode', () => {
    const onChange = vi.fn()
    render(<Harness commitMode="blur" onChange={onChange} />)
    const input = screen.getByRole('combobox') as HTMLInputElement

    clickClear()
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('')

    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('')
    expect(input.value).toBe('')
  })
})
