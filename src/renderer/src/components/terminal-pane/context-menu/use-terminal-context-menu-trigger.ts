import { useEffect, useRef, useState } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { TerminalPasteSource } from '../input/paste/terminal-paste-model'
import { copyTerminalSelection } from '../clipboard/terminal-selection-copy'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { createTerminalRightClickPasteCapture } from '../input/paste/create-terminal-right-click-paste-capture'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import type { ExternalLinkMenuTarget } from '@/components/link-actions/external-link-menu-model'
import { terminalLinkMenuTarget } from './terminal-link-menu-target'

type UseTerminalContextMenuTriggerDeps = {
  managerRef: React.RefObject<PaneManager | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  contextPaneIdRef: React.RefObject<number | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  worktreeId: string
  rightClickToPaste: boolean
  pasteResolvedPane: (
    source: Extract<TerminalPasteSource, 'context-menu' | 'right-click'>
  ) => Promise<void>
}

type TerminalContextMenuTrigger = {
  open: boolean
  setOpen: React.Dispatch<React.SetStateAction<boolean>>
  point: { x: number; y: number }
  /** The web link under the right-click that opened the menu; null off a link. */
  linkTarget: ExternalLinkMenuTarget | null
  menuOpenedAtRef: React.RefObject<number>
  onContextMenuCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  onMouseDownCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  onPaneTitleContextMenu: (event: React.MouseEvent<HTMLElement>, paneId: number) => void
}

export function useTerminalContextMenuTrigger({
  managerRef,
  containerRef,
  contextPaneIdRef,
  paneTransportsRef,
  worktreeId,
  rightClickToPaste,
  pasteResolvedPane
}: UseTerminalContextMenuTriggerDeps): TerminalContextMenuTrigger {
  const menuOpenedAtRef = useRef(0)
  const [open, setOpen] = useState(false)
  const [point, setPoint] = useState({ x: 0, y: 0 })
  const [linkTarget, setLinkTarget] = useState<ExternalLinkMenuTarget | null>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    const closeMenu = (): void => {
      if (Date.now() - menuOpenedAtRef.current < 100) {
        return
      }
      setOpen(false)
    }
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [open])

  const openContextMenu = (
    event: React.MouseEvent<HTMLElement>,
    clickedPaneId: number | null,
    boundsElement: HTMLElement,
    readsLink: boolean
  ): void => {
    event.preventDefault()
    window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    const manager = managerRef.current
    if (!manager) {
      contextPaneIdRef.current = null
      return
    }
    const clickedPane =
      clickedPaneId !== null
        ? (manager.getPanes().find((pane) => pane.id === clickedPaneId) ?? null)
        : null
    contextPaneIdRef.current = clickedPane?.id ?? null

    // Configured right-click copies selection or pastes; Ctrl+right-click preserves menu access.
    if (rightClickToPaste && !event.ctrlKey) {
      event.stopPropagation()
      if (!clickedPane) {
        return
      }
      if (clickedPane.terminal.getSelection()) {
        void copyTerminalSelection({
          terminal: clickedPane.terminal,
          writeClipboardText: window.api.ui.writeTerminalClipboardText,
          clearSelectionOnSuccess: true
        }).catch(() => {
          // Failed copy leaves selection available for retry.
        })
      } else {
        void pasteResolvedPane('right-click')
      }
      return
    }

    menuOpenedAtRef.current = Date.now()
    const bounds = boundsElement.getBoundingClientRect()
    setLinkTarget(
      clickedPane && readsLink
        ? terminalLinkMenuTarget(
            clickedPane.terminal,
            event.nativeEvent,
            paneTransportsRef.current.get(clickedPane.id),
            worktreeId
          )
        : null
    )
    setPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    setOpen(true)
  }

  const findClickedPane = (target: EventTarget | null): ManagedPane | null => {
    const manager = managerRef.current
    if (!manager || !(target instanceof Node)) {
      return null
    }
    return manager.getPanes().find((pane) => pane.container.contains(target)) ?? null
  }

  const { onMouseDownCapture } = createTerminalRightClickPasteCapture({
    rightClickToPaste,
    findClickedPane
  })

  const onContextMenuCapture = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target
    if (!managerRef.current || !(target instanceof Node)) {
      event.preventDefault()
      contextPaneIdRef.current = null
      return
    }
    openContextMenu(event, findClickedPane(target)?.id ?? null, event.currentTarget, true)
  }

  const onPaneTitleContextMenu = (event: React.MouseEvent<HTMLElement>, paneId: number): void => {
    const boundsElement = containerRef.current
    if (!boundsElement) {
      event.preventDefault()
      return
    }
    openContextMenu(event, paneId, boundsElement, false)
  }

  return {
    open,
    setOpen,
    point,
    linkTarget,
    menuOpenedAtRef,
    onContextMenuCapture,
    onMouseDownCapture,
    onPaneTitleContextMenu
  }
}
