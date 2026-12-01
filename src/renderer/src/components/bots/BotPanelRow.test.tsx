// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Pause } from 'lucide-react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotPanelSection } from './BotPanelSection'
import { BotPanelRow, BotRowIconButton, BotRowMoreMenu } from './BotPanelRow'
import { BotPanelRowLeaveAction } from './use-bot-panel-row-leave-focus'

afterEach(() => {
  // Settle the keyboard-navigation flag's clear before the next test's clock.
  if (vi.isFakeTimers()) {
    act(() => {
      vi.runOnlyPendingTimers()
    })
    vi.useRealTimers()
  }
  cleanup()
})

/** The card's open delay runs on the test's fake clock; call `vi.useFakeTimers()` first. */
const wait = (ms: number): void =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })

const openCard = (): Element | null =>
  document.querySelector('[data-slot="hover-card-content"][data-state="open"]')

function Row({
  name,
  rowKey = name,
  pauseLabel = 'Pause',
  pauseDisabled = false,
  pinFirst = false,
  pauseSlot
}: {
  name: string
  rowKey?: string
  pauseLabel?: string
  pauseDisabled?: boolean
  /** Another action ahead of Pause, so Pause's place among the controls shifts. */
  pinFirst?: boolean
  /** Remounts Pause's slot with a new button when it changes, as a swap of action type does. */
  pauseSlot?: string
}): React.JSX.Element {
  return (
    <BotPanelRow
      rowKey={rowKey}
      icon={null}
      title={name}
      card={{ state: null, facts: [{ text: `${name} runs daily` }] }}
      onOpen={vi.fn()}
      contextMenu={[{ icon: null, label: `Delete ${name}`, onSelect: vi.fn() }]}
      actions={
        <>
          {pinFirst ? (
            <BotRowIconButton label="Pin" onClick={vi.fn()}>
              <Pause />
            </BotRowIconButton>
          ) : null}
          <BotRowIconButton
            key={pauseSlot}
            label={pauseLabel}
            disabled={pauseDisabled}
            onClick={vi.fn()}
          >
            <Pause />
          </BotRowIconButton>
          <BotRowMoreMenu
            groups={[[{ icon: null, label: `Run ${name} now`, onSelect: vi.fn() }]]}
          />
        </>
      }
    />
  )
}

function List({
  rows,
  section = true,
  leaveAction = null,
  open = true,
  offline = false
}: {
  rows: readonly {
    key: string
    name: string
    pauseLabel?: string
    pinFirst?: boolean
    pauseSlot?: string
    /** A React key other than its identity: the same row remounting, as a move between lists does. */
    mountKey?: string
  }[]
  section?: boolean
  leaveAction?: (() => boolean) | null
  open?: boolean
  /** The panel's rows sit in a fieldset that disables them offline; its gear stays outside. */
  offline?: boolean
}): React.JSX.Element {
  return (
    <TooltipProvider>
      <div data-bot-items-scroller="" data-bot-home-panel="" tabIndex={-1}>
        <button type="button" data-bot-panel-gear="">
          Settings
        </button>
        <fieldset disabled={offline}>
          {section ? (
            <BotPanelRowLeaveAction value={leaveAction}>
              <BotPanelSection title="Automations" fold={{ open, onOpenChange: vi.fn() }}>
                {rows.map((row) => (
                  <Row
                    key={row.mountKey ?? row.key}
                    rowKey={row.key}
                    name={row.name}
                    pauseLabel={row.pauseLabel}
                    pinFirst={row.pinFirst}
                    pauseSlot={row.pauseSlot}
                  />
                ))}
              </BotPanelSection>
            </BotPanelRowLeaveAction>
          ) : null}
        </fieldset>
      </div>
      <button type="button">Outside</button>
    </TooltipProvider>
  )
}

const rowsOf = (...names: string[]) => names.map((name) => ({ key: name, name }))
const title = (name: string): HTMLElement => screen.getByRole('button', { name })

it('does not open the row card when code moves focus to the title', () => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest')} />)
  act(() => title('Digest').focus())
  wait(500)
  expect(openCard()).toBeNull()
})

it('opens the row card when keyboard navigation focuses the title', () => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest')} />)
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Tab' })
    title('Digest').focus()
  })
  wait(500)
  expect(openCard()?.textContent).toContain('Digest runs daily')
})

it.each([
  ['a modified key', () => fireEvent.keyDown(document.body, { key: 'Tab', ctrlKey: true })],
  [
    'a key then a press',
    () => {
      fireEvent.keyDown(document.body, { key: 'ArrowDown' })
      fireEvent.pointerDown(document.body)
    }
  ]
])('does not count focus after %s as keyboard navigation', (_name, before) => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest')} />)
  act(() => {
    before()
    title('Digest').focus()
  })
  wait(500)
  expect(openCard()).toBeNull()
})

it('keeps the row actions laid out so Tab can move from the title to them', () => {
  render(<List rows={rowsOf('Digest')} />)
  // Named for their row, since they are in the accessibility tree while hidden too.
  const pause = screen.getByRole('button', { name: 'Pause Digest' })
  const more = screen.getByRole('button', { name: 'More Digest' })
  // `hidden` is display:none, which makes them unfocusable the moment the title blurs.
  expect(pause.closest('.hidden')).toBeNull()
  expect(more.closest('.hidden')).toBeNull()
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-bot-panel-row] button')]
  expect(buttons).toEqual([title('Digest'), pause, more])
})

it('skips a disabled Pause but keeps More in the Tab order', () => {
  render(
    <TooltipProvider>
      <section>
        <Row name="Digest" pauseDisabled />
      </section>
    </TooltipProvider>
  )
  expect(screen.getByRole('button', { name: 'Pause Digest' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'More Digest' }).tabIndex).toBe(0)
})

it('opens the More menu with Enter', async () => {
  render(<List rows={rowsOf('Digest')} />)
  const more = screen.getByRole('button', { name: 'More Digest' })
  act(() => more.focus())
  fireEvent.keyDown(more, { key: 'Enter' })
  expect(await screen.findByRole('menuitem', { name: 'Run Digest now' })).toBeTruthy()
})

it('moves focus to the next row when a focused row leaves', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  act(() => title('B').focus())
  view.rerender(<List rows={rowsOf('A', 'C')} />)
  await act(async () => {})
  expect(document.activeElement).toBe(title('C'))
})

it('moves focus to the previous row when the last focused row leaves', async () => {
  const view = render(<List rows={rowsOf('A', 'B')} />)
  act(() => title('B').focus())
  view.rerender(<List rows={rowsOf('A')} />)
  await act(async () => {})
  expect(document.activeElement).toBe(title('A'))
})

it('moves focus to the section header when the only row leaves', async () => {
  const view = render(<List rows={rowsOf('A')} />)
  act(() => title('A').focus())
  view.rerender(<List rows={[]} />)
  await act(async () => {})
  expect(document.activeElement?.getAttribute('aria-expanded')).toBe('true')
})

it('moves focus to the fold header, folded, when the section folds away its focused row', async () => {
  const view = render(<List rows={rowsOf('A')} />)
  act(() => title('A').focus())
  view.rerender(<List rows={[]} open={false} />)
  await act(async () => {})
  expect(document.activeElement?.getAttribute('aria-expanded')).toBe('false')
})

it('moves focus from a focused row action too', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  act(() => screen.getByRole('button', { name: 'Pause B' }).focus())
  view.rerender(<List rows={rowsOf('A', 'C')} />)
  await act(async () => {})
  expect(document.activeElement).toBe(title('C'))
})

it('never moves focus that is outside the leaving row', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  const outside = screen.getByRole('button', { name: 'Outside' })
  act(() => outside.focus())
  view.rerender(<List rows={rowsOf('A', 'C')} />)
  await act(async () => {})
  expect(document.activeElement).toBe(outside)
})

it('does not take focus back when a press moved it to the page', async () => {
  render(<List rows={rowsOf('A', 'B')} />)
  act(() => title('A').focus())
  act(() => {
    fireEvent.pointerDown(document.body)
    fireEvent.blur(title('A'))
    title('A').blur()
  })
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it('moves focus to the row name when its focused action turns disabled', () => {
  const view = render(
    <TooltipProvider>
      <section>
        <Row name="Digest" />
      </section>
    </TooltipProvider>
  )
  act(() => screen.getByRole('button', { name: 'Pause Digest' }).focus())
  view.rerender(
    <TooltipProvider>
      <section>
        <Row name="Digest" pauseDisabled />
      </section>
    </TooltipProvider>
  )
  expect(document.activeElement).toBe(title('Digest'))
})

it('does not count arrow keys typed in a text field as navigation', () => {
  vi.useFakeTimers()
  render(
    <>
      <input aria-label="Search" />
      <List rows={rowsOf('Digest')} />
    </>
  )
  act(() => {
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search' }), { key: 'ArrowDown' })
    title('Digest').focus()
  })
  wait(500)
  expect(openCard()).toBeNull()
})

it('scans past neighbours that left with it', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C', 'D')} />)
  act(() => title('B').focus())
  view.rerender(<List rows={rowsOf('A', 'D')} />)
  await act(async () => {})
  expect(document.activeElement).toBe(title('D'))
})

const keyboardFocus = (element: HTMLElement): void =>
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Tab' })
    element.focus()
  })

it('closes the row card when the row is pressed, so a menu never opens beside it', () => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest')} />)
  keyboardFocus(title('Digest'))
  wait(500)
  expect(openCard()).not.toBeNull()
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More Digest' }))
  wait(50)
  expect(openCard()).toBeNull()
})

it('closes a card keyboard focus opened when the pointer reaches another row', () => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest', 'Changelog')} />)
  keyboardFocus(title('Digest'))
  wait(500)
  expect(openCard()?.textContent).toContain('Digest runs daily')
  fireEvent.pointerOver(title('Changelog'), { pointerType: 'mouse' })
  wait(50)
  expect(openCard()).toBeNull()
  expect(document.activeElement).toBe(title('Digest'))
})

it('closes the row card with Escape and leaves focus on the row', () => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest')} />)
  keyboardFocus(title('Digest'))
  wait(500)
  expect(openCard()).not.toBeNull()
  fireEvent.keyDown(title('Digest'), { key: 'Escape' })
  wait(50)
  expect(openCard()).toBeNull()
  expect(document.activeElement).toBe(title('Digest'))
})

it.each([
  ['Shift+F10', { key: 'F10', shiftKey: true }],
  ['the ContextMenu key', { key: 'ContextMenu' }]
])('opens the row menu with %s and closes its card', (_name, key) => {
  vi.useFakeTimers()
  render(<List rows={rowsOf('Digest')} />)
  keyboardFocus(title('Digest'))
  wait(500)
  fireEvent.keyDown(title('Digest'), key)
  wait(50)
  expect(screen.getByRole('menuitem', { name: 'Delete Digest' })).toBeTruthy()
  expect(openCard()).toBeNull()
})

it('asks the section for its action before the header when the last row leaves', async () => {
  const outside = (): boolean => {
    screen.getByRole('button', { name: 'Outside' }).focus()
    return true
  }
  const action = vi.fn(outside)
  const view = render(<List rows={rowsOf('A')} leaveAction={action} />)
  act(() => title('A').focus())
  view.rerender(<List rows={[]} leaveAction={action} />)
  await act(async () => {})
  expect(action).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Outside' }))
})

it('puts focus back on the same control of a row that comes back', async () => {
  const view = render(<List rows={rowsOf('A', 'B')} />)
  const moreOf = (name: string): HTMLElement =>
    title(name)
      .closest<HTMLElement>('[data-bot-panel-row]')!
      .querySelector<HTMLElement>('button[data-bot-row-more]')!
  act(() => moreOf('B').focus())
  view.rerender(
    <List
      rows={[
        { key: 'A', name: 'A' },
        { key: 'B', name: 'B', mountKey: 'B-remounted' }
      ]}
    />
  )
  await act(async () => {})
  expect(document.activeElement).toBe(moreOf('B'))
})

it('moves focus on when a row leaves while its More menu has focus', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  const more = title('B')
    .closest<HTMLElement>('[data-bot-panel-row]')!
    .querySelector<HTMLElement>('button[data-bot-row-more]')!
  act(() => more.focus())
  fireEvent.keyDown(more, { key: 'Enter' })
  const item = await screen.findByRole('menuitem', { name: 'Run B now' })
  act(() => item.focus())
  view.rerender(<List rows={rowsOf('A', 'C')} />)
  await act(async () => {})
  expect(screen.queryByRole('menuitem', { name: 'Run B now' })).toBeNull()
  expect(document.activeElement).toBe(title('C'))
})

// Focus stays in a menu through its exit animation (a delete without a confirm can land in it), while
// Radix already marks its trigger closed: `aria-expanded="false"`, no `aria-controls`, and a context
// menu's row `data-state="closed"`. happy-dom runs no animations, so the menu is put in that state.
function markClosing(row: HTMLElement): void {
  for (const trigger of row.querySelectorAll('[aria-expanded="true"]')) {
    trigger.setAttribute('aria-expanded', 'false')
    trigger.removeAttribute('aria-controls')
  }
  if (row.dataset.state === 'open') {
    row.dataset.state = 'closed'
  }
}

// By key: an open modal menu hides the rest of the page from role queries.
const rowOf = (key: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-bot-panel-row="${key}"]`)!

for (const [menu, open] of [
  [
    'More',
    (name: string) => {
      const more = rowOf(name).querySelector<HTMLElement>('button[data-bot-row-more]')!
      act(() => more.focus())
      fireEvent.keyDown(more, { key: 'Enter' })
    }
  ],
  [
    'Shift+F10',
    (name: string) => {
      const titleButton = rowOf(name).querySelector<HTMLElement>('button')!
      act(() => titleButton.focus())
      fireEvent.keyDown(titleButton, { key: 'F10', shiftKey: true })
    }
  ]
] as const) {
  it(`moves focus on when a row leaves while its ${menu} menu is still closing`, async () => {
    const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
    open('B')
    const item = await screen.findByRole('menuitem', { name: /B/ })
    act(() => item.focus())
    markClosing(rowOf('B'))
    view.rerender(<List rows={rowsOf('A', 'C')} />)
    await act(async () => {})
    expect(document.activeElement).toBe(title('C'))
  })
}

// Radix returns focus to a menu's trigger a tick after the menu unmounts; focus is on the page meanwhile.
it('moves focus on when a row leaves after its menu closed but before the menu returned focus', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  const more = rowOf('B').querySelector<HTMLElement>('button[data-bot-row-more]')!
  act(() => more.focus())
  fireEvent.keyDown(more, { key: 'Enter' })
  const item = await screen.findByRole('menuitem', { name: 'Run B now' })
  act(() => item.focus())
  fireEvent.keyDown(item, { key: 'Enter' })
  expect(screen.queryByRole('menuitem', { name: 'Run B now' })).toBeNull()
  expect(document.activeElement).toBe(document.body)
  view.rerender(<List rows={rowsOf('A', 'C')} />)
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  expect(document.activeElement).toBe(title('C'))
})

it('falls back to the panel gear when the whole section goes', async () => {
  const view = render(<List rows={rowsOf('A')} />)
  act(() => title('A').focus())
  view.rerender(<List rows={rowsOf('A')} section={false} />)
  await act(async () => {})
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings' }))
})

const pauseOf = (name: string): HTMLElement => screen.getByRole('button', { name: `Pause ${name}` })

it("never hands a leaving row's control to an unrelated row with the same title", async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  act(() => pauseOf('B').focus())
  // Another automation also named B takes its place; only the key (its id) names the same row.
  view.rerender(
    <List
      rows={[
        { key: 'A', name: 'A' },
        { key: 'B-other', name: 'B' },
        { key: 'C', name: 'C' }
      ]}
    />
  )
  await act(async () => {})
  expect(document.activeElement).toBe(title('C'))
})

it("keeps a remounted row's named control when the controls ahead of it change", async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  act(() => pauseOf('B').focus())
  view.rerender(
    <List
      rows={[
        { key: 'A', name: 'A' },
        { key: 'B', name: 'B', pinFirst: true, mountKey: 'B-remounted' },
        { key: 'C', name: 'C' }
      ]}
    />
  )
  await act(async () => {})
  expect(document.activeElement).toBe(pauseOf('B'))
})

it('keeps focus on the same control when React moves its row (control)', async () => {
  const view = render(<List rows={rowsOf('A', 'B', 'C')} />)
  act(() => pauseOf('A').focus())
  const rowA = title('A').closest('[data-bot-panel-row]')!
  const moves: Node[] = []
  const watch = new MutationObserver((records) =>
    records.forEach((record) => moves.push(...record.removedNodes))
  )
  watch.observe(rowA.parentElement!, { childList: true })
  // React keeps C in place and moves A (and B) after it.
  view.rerender(<List rows={rowsOf('C', 'A', 'B')} />)
  await act(async () => {})
  watch.disconnect()
  expect(moves).toContain(rowA)
  expect(document.activeElement).toBe(pauseOf('A'))
})

it('leaves focus on the page when code blurs a row control that stayed in place', async () => {
  render(<List rows={rowsOf('A', 'B')} />)
  act(() => title('A').focus())
  act(() => title('A').blur())
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it('leaves focus on the page after a touch release took it there', async () => {
  render(<List rows={rowsOf('A', 'B')} />)
  act(() => title('A').focus())
  fireEvent.pointerDown(document.body, { pointerType: 'touch' })
  // The press's own task is over by the time a touch release moves focus.
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  act(() => title('A').blur())
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it("moves focus to the new control when a focused action's slot is replaced", async () => {
  const view = render(<List rows={[{ key: 'A', name: 'A', pauseSlot: 'pause' }]} />)
  act(() => pauseOf('A').focus())
  view.rerender(
    <List rows={[{ key: 'A', name: 'A', pauseSlot: 'resume', pauseLabel: 'Resume' }]} />
  )
  await act(async () => {})
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Resume A' }))
})

it('moves focus to the panel gear when the panel goes offline under a focused row', async () => {
  const view = render(<List rows={rowsOf('A', 'B')} />)
  act(() => pauseOf('B').focus())
  view.rerender(<List rows={rowsOf('A', 'B')} offline />)
  await act(async () => {})
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings' }))
})
