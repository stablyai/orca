import type React from 'react'
import { useRef, useState } from 'react'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import { resolvePaletteFocusRestoreTarget } from '../cmd-j/palette-focus-restore-target'
import type { QuiboSectionId } from './quibo-shell-types'

/** What a row stands for. The drawer reads the ticket itself, so it changes with the data. */
export type QuiboTicketRef =
  /** One computer's copy of an engine ticket, by its `QuiboSourcedTicket` key. */
  | { kind: 'engine'; key: string; id: string }
  /** An engine ticket whose computer the list does not know. */
  | { kind: 'engine-id'; id: string }
  | { kind: 'notion'; task: NotionTask; boardName: string }

/** The part of the drawer a list needs. */
export type QuiboTicketDrawer = {
  /** What the drawer or its full view shows; null while it is closed. */
  current: QuiboTicketRef | null
  /** `findRow` gives the element that takes the focus back when the drawer closes. */
  open: (
    ticket: QuiboTicketRef,
    findRow: () => HTMLElement | null,
    /** The list's own keys while the panel itself has the focus, such as the arrows. */
    onPanelKey?: (event: React.KeyboardEvent) => void
  ) => void
  close: () => void
  /** Reads the Notion card again; engine tickets follow the shell's own refresh. */
  reload: () => void
}

type Opened = {
  ticket: QuiboTicketRef
  findRow: () => HTMLElement | null
  onPanelKey?: (event: React.KeyboardEvent) => void
  scope: string
  /** Changes with each request, also for the same ticket. */
  id: number
  expanded: boolean
  full: boolean
  reloads: number
}

type DrawerScope = { computerId: string; orgName: string | null; section: QuiboSectionId }

const PANEL = '[data-quibo-ticket-drawer]'
const LIST_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'j', 'k', '/'])
const LISTS: ReadonlySet<QuiboSectionId> = new Set(['tasks', 'factory', 'apps'])

const scopeKey = ({ computerId, orgName, section }: DrawerScope): string =>
  JSON.stringify([computerId, orgName, section])

export function useQuiboTicketDrawer({
  setSection,
  ...at
}: DrawerScope & { setSection: (section: QuiboSectionId) => void }) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const requests = useRef(0)
  const surfaceRef = useRef<HTMLDivElement>(null)
  // Another organisation, computer or section must not keep this one's ticket.
  if (opened && opened.scope !== scopeKey(at)) {
    setOpened(null)
  }

  const openIn = (
    section: QuiboSectionId,
    ticket: QuiboTicketRef,
    findRow: () => HTMLElement | null,
    onPanelKey?: (event: React.KeyboardEvent) => void
  ): void => {
    requests.current += 1
    const id = requests.current
    setOpened((last) => ({
      ticket,
      findRow,
      onPanelKey,
      scope: scopeKey({ ...at, section }),
      id,
      expanded: last?.expanded ?? false,
      full: false,
      reloads: 0
    }))
  }
  const change = (next: Partial<Pick<Opened, 'ticket' | 'expanded' | 'full'>>): void =>
    setOpened((last) => last && { ...last, ...next })

  const close = (): void => {
    const focused = document.activeElement
    if (!focused || focused === document.body || focused.closest(PANEL)) {
      const row = opened?.findRow() ?? surfaceRef.current
      resolvePaletteFocusRestoreTarget(row)?.focus({ preventScroll: true })
    }
    setOpened(null)
  }

  /** A ticket covers its section, so going to that same section closes it too. */
  const goToSection = (section: QuiboSectionId): void => {
    close()
    setSection(section)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!opened) {
      return
    }
    if (event.key !== 'Escape') {
      // Inside the panel these keys scroll, and in the full view the list is out of sight.
      const target = event.target instanceof Element ? event.target : null
      if (!opened.full && target?.matches(PANEL)) {
        opened.onPanelKey?.(event)
      } else if (LIST_KEYS.has(event.key) && (opened.full || target?.closest(PANEL))) {
        event.stopPropagation()
      }
      return
    }
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      textFieldClaimsActionKey(event.nativeEvent) ||
      hasVisibleOverlay()
    ) {
      return
    }
    event.preventDefault()
    if (opened.full) {
      change({ full: false })
    } else {
      close()
    }
  }

  const list: QuiboTicketDrawer = {
    current: opened?.ticket ?? null,
    open: (ticket, findRow, onPanelKey) => openIn(at.section, ticket, findRow, onPanelKey),
    close,
    reload: () => setOpened((last) => last && { ...last, reloads: last.reloads + 1 })
  }
  return {
    list,
    opened,
    openIn,
    goToSection,
    change,
    /** For the element around the lists and the drawer; it can take the focus so Escape works there. */
    surface: { ref: surfaceRef, onKeyDown, tabIndex: LISTS.has(at.section) ? -1 : undefined }
  }
}

export type QuiboTicketDrawerState = ReturnType<typeof useQuiboTicketDrawer>
