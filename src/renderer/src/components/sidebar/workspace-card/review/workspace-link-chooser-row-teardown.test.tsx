// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { useWorktreeCardDetailsHoverControl } from '../details/worktree-card-details-hover-state'
import { useWorkspaceReferenceLinkActions } from './use-workspace-reference-link-actions'
import type * as HttpLinkMode from '@/lib/links/preferences/http-link-mode'

// Routing is not under test: a plain click on the link opens the real chooser for it.
vi.mock('@/components/native-chat/links/actions/native-chat-web-link-actions', () => ({
  handleNativeChatWebLink: (
    _event: unknown,
    url: string,
    deps: { request: (request: LinkActionRequest) => void; restoreFocus: () => void }
  ) => {
    deps.request({
      anchorX: 0,
      anchorY: 0,
      destination: url,
      kind: 'url',
      primary: { label: 'Orca browser', run: () => {} },
      alternate: { label: 'System browser', external: true, run: () => {} },
      restoreFocus: deps.restoreFocus
    })
    return 'chooser'
  }
}))
vi.mock('@/components/native-chat/links/actions/native-chat-link-target-actions', () => ({
  resolveNativeChatHttpLinkRouting: () => ({
    destinations: { primary: 'orca', alternate: 'system' },
    sourceOwner: { kind: 'local' }
  })
}))
vi.mock('@/lib/links/preferences/http-link-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof HttpLinkMode>()),
  usesHttpLinkMode: () => false
}))

const URL = 'https://example.com/'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** A classic sidebar row: title, metadata hover trigger, and its hover card's link and chooser. */
function Row({ id, selected }: { id: string; selected: boolean }): React.JSX.Element {
  const control = useWorktreeCardDetailsHoverControl()
  const { linkActionPopoverProps, onOpenLink } = useWorkspaceReferenceLinkActions(id, control)
  return (
    <div role="option" id={id} aria-selected={selected}>
      <span data-worktree-title-inline-rename="" tabIndex={0}>
        {id}
      </span>
      {/* The metadata hover trigger: an anchor-typed element with no href, so no tab stop. */}
      <a ref={control.registerInvoker}>meta</a>
      {/* The hover card is portaled out of the row, as in the app. */}
      {createPortal(
        <a href={URL} data-link={id} onClick={(event) => onOpenLink(URL, event)}>
          {URL}
        </a>,
        document.body
      )}
      <LinkActionPopover {...linkActionPopoverProps} />
    </div>
  )
}

type Rows = { id: string; key: string }[]

function Sidebar({
  rows,
  activeRow = 'a',
  hidden = false
}: {
  rows: Rows
  activeRow?: string | null
  hidden?: boolean
}): React.JSX.Element {
  return (
    <TooltipProvider>
      <div
        role="listbox"
        tabIndex={0}
        aria-label="Worktrees"
        aria-activedescendant={activeRow ?? undefined}
        hidden={hidden}
        data-list="workspaces"
      >
        {rows.map((row) => (
          <Row key={row.key} id={row.id} selected={row.id === 'a'} />
        ))}
      </div>
      <input data-outside aria-label="Elsewhere" />
    </TooltipProvider>
  )
}

const ROWS: Rows = [
  { id: 'a', key: 'a' },
  { id: 'b', key: 'b' },
  { id: 'c', key: 'c' }
]

const listbox = () => document.querySelector<HTMLElement>('[data-list="workspaces"]')!
const choosers = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-link-action-popover]'))

/** Opens row `id`'s chooser from its hover card link and moves focus onto its first choice. */
function openChooserFocused(id: string): HTMLElement {
  const before = choosers()
  fireEvent.click(document.querySelector(`[data-link="${id}"]`)!)
  const chooser = choosers().find((element) => !before.includes(element))!
  act(() => chooser.querySelector<HTMLElement>('button')!.focus())
  expect(chooser.contains(document.activeElement)).toBe(true)
  return chooser
}

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]'
/** Where Tab goes next, in document order, from the focused element. */
function nextTabTarget(): Element | undefined {
  const stops: Element[] = Array.from(document.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (element) => element.tabIndex >= 0 && !element.closest('[hidden]')
  )
  const active = document.activeElement
  return active ? stops[stops.indexOf(active) + 1] : undefined
}

const listState = () => ({
  selected: Array.from(document.querySelectorAll('[aria-selected="true"]')).map((row) => row.id),
  activeRow: listbox().getAttribute('aria-activedescendant')
})

const removals: [string, Rows, { activeRow?: string | null; hidden?: boolean }?][] = [
  ['deleted', ROWS.filter((row) => row.id !== 'b')],
  ['re-keyed', ROWS.map((row) => (row.id === 'b' ? { ...row, key: 'b:moved' } : row))],
  // A non-scroll state change, such as its group collapsing or a filter, drops the row.
  ['filtered out', [ROWS[0], ROWS[2]]]
]

describe('a focused link chooser whose sidebar row goes away', () => {
  for (const [how, rows] of removals) {
    it(`returns focus to that row's list when the row is ${how}`, () => {
      const view = render(<Sidebar rows={ROWS} />)
      openChooserFocused('b')
      view.rerender(<Sidebar rows={rows} />)
      expect(document.activeElement).toBe(listbox())
      expect(listState()).toEqual({ selected: ['a'], activeRow: 'a' })
      // Tab from the list moves into its first rendered row, as from any list focus.
      expect(nextTabTarget()).toBe(document.querySelector('#a [data-worktree-title-inline-rename]'))
    })
  }

  it('focuses the list itself when it has no active row', () => {
    const view = render(<Sidebar rows={ROWS} activeRow={null} />)
    openChooserFocused('b')
    view.rerender(<Sidebar rows={removals[0][1]} activeRow={null} />)
    expect(document.activeElement).toBe(listbox())
    expect(listbox().hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('leaves focus that moved elsewhere where it is', () => {
    const view = render(<Sidebar rows={ROWS} />)
    openChooserFocused('b')
    const outside = document.querySelector<HTMLElement>('[data-outside]')!
    act(() => outside.focus())
    view.rerender(<Sidebar rows={removals[0][1]} />)
    expect(document.activeElement).toBe(outside)
  })

  it('leaves focus in a newer chooser', () => {
    const view = render(<Sidebar rows={ROWS} />)
    openChooserFocused('b')
    const newer = openChooserFocused('c')
    view.rerender(<Sidebar rows={removals[0][1]} />)
    expect(newer.contains(document.activeElement)).toBe(true)
  })

  it('does not move focus while the window is not focused', () => {
    const view = render(<Sidebar rows={ROWS} />)
    openChooserFocused('b')
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    view.rerender(<Sidebar rows={removals[0][1]} />)
    expect(document.activeElement).not.toBe(listbox())
  })

  it('does not move focus to a list that is no longer usable', () => {
    const view = render(<Sidebar rows={ROWS} />)
    const chooser = openChooserFocused('b')
    // Hidden first, as when another sidebar page covers the list; the chooser keeps focus.
    view.rerender(<Sidebar rows={ROWS} hidden />)
    expect(chooser.contains(document.activeElement)).toBe(true)
    view.rerender(<Sidebar rows={removals[0][1]} hidden />)
    expect(document.activeElement).not.toBe(listbox())
  })

  it('moves nothing when a row goes away with its chooser closed', () => {
    const view = render(<Sidebar rows={ROWS} />)
    const outside = document.querySelector<HTMLElement>('[data-outside]')!
    act(() => outside.focus())
    view.rerender(<Sidebar rows={removals[0][1]} />)
    expect(document.activeElement).toBe(outside)
  })
})
