// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Command, CommandInput, CommandItem, CommandList } from './command'

afterEach(cleanup)

const rows = ['alpha', 'beta', 'gamma']

function renderList(props: React.ComponentProps<typeof Command> = {}) {
  render(
    <Command shouldFilter={false} {...props}>
      <CommandList>
        {rows.map((row) => (
          <CommandItem key={row} value={row}>
            {row}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  )
  return screen.getAllByRole('option')
}

function selectedText(items: HTMLElement[]): string {
  return items.find((item) => item.getAttribute('aria-selected') === 'true')?.textContent ?? ''
}

describe('Command vim keys on a non-Latin layout', () => {
  it('steps the highlight with the physical N/J/P/K keys', () => {
    const items = renderList()
    expect(selectedText(items)).toBe('alpha')

    fireEvent.keyDown(items[0], { key: 'т', code: 'KeyN', ctrlKey: true })
    expect(selectedText(items)).toBe('beta')

    fireEvent.keyDown(items[0], { key: 'о', code: 'KeyJ', ctrlKey: true })
    expect(selectedText(items)).toBe('gamma')

    fireEvent.keyDown(items[1], { key: 'л', code: 'KeyK', ctrlKey: true })
    expect(selectedText(items)).toBe('beta')

    fireEvent.keyDown(items[1], { key: 'з', code: 'KeyP', ctrlKey: true })
    expect(selectedText(items)).toBe('alpha')
  })

  it('leaves a chord the list already handled alone', () => {
    const items = renderList({
      onKeyDown: (event) => {
        if (event.key === 'т') {
          event.preventDefault()
        }
      }
    })
    fireEvent.keyDown(items[0], { key: 'т', code: 'KeyN', ctrlKey: true })
    expect(selectedText(items)).toBe('alpha')
  })

  it('hands list handlers the Latin Ctrl+N chord, not an arrow', () => {
    const seen: string[] = []
    const items = renderList({
      onKeyDown: (event) => seen.push(`${event.ctrlKey ? 'Ctrl+' : ''}${event.key}`)
    })
    fireEvent.keyDown(items[0], { key: 'т', code: 'KeyN', ctrlKey: true })
    expect(seen).toEqual(['Ctrl+т', 'Ctrl+n'])
  })

  it('replays from the focused input so window shortcut policies see a text-field press', () => {
    render(
      <Command shouldFilter={false}>
        <CommandInput placeholder="Search" />
        <CommandList>
          {rows.map((row) => (
            <CommandItem key={row} value={row}>
              {row}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    )
    const input = screen.getByPlaceholderText('Search')
    const seen: { key: string; target: EventTarget | null; repeat: boolean }[] = []
    const record = (event: KeyboardEvent): void => {
      seen.push({ key: event.key, target: event.target, repeat: event.repeat })
    }
    window.addEventListener('keydown', record, true)
    try {
      fireEvent.keyDown(input, { key: 'т', code: 'KeyN', ctrlKey: true, repeat: true })
    } finally {
      window.removeEventListener('keydown', record, true)
    }
    expect(seen).toEqual([
      { key: 'т', target: input, repeat: true },
      { key: 'n', target: input, repeat: true }
    ])
    expect(selectedText(screen.getAllByRole('option'))).toBe('beta')
  })

  it('leaves the press untouched when vimBindings is off', () => {
    const seen: string[] = []
    const items = renderList({
      vimBindings: false,
      onKeyDown: (event) => seen.push(`${event.ctrlKey ? 'Ctrl+' : ''}${event.key}`)
    })
    const notPrevented = fireEvent.keyDown(items[0], { key: 'т', code: 'KeyN', ctrlKey: true })
    expect(notPrevented).toBe(true)
    expect(seen).toEqual(['Ctrl+т'])
  })
})
