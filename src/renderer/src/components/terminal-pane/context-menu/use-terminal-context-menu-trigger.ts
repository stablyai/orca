import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { focusPaneIfFocusUnclaimed } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { paneIsCoveredByNativeChat } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { TerminalPasteSource } from '../input/paste/terminal-paste-model'
import { copyTerminalSelection } from '../clipboard/terminal-selection-copy'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import {
  captureTerminalInlineImageCell,
  type TerminalInlineImageCell
} from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import { getTerminalBufferPositionForMouseEvent } from '../input/pointer/terminal-mouse-buffer-position'
import { createTerminalRightClickPasteCapture } from '../input/paste/create-terminal-right-click-paste-capture'

type UseTerminalContextMenuTriggerDeps = {
  managerRef: React.RefObject<PaneManager | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  contextPaneIdRef: React.RefObject<number | null>
  rightClickToPaste: boolean
  pasteResolvedPane: (
    source: Extract<TerminalPasteSource, 'context-menu' | 'right-click'>
  ) => Promise<void>
}

export type TerminalMenuInlineImage = TerminalInlineImageCell & {
  getActivePaneId: () => number | null
  isCurrent: () => boolean
  restoreFocus: () => void
}

type TerminalContextMenuTrigger = {
  open: boolean
  setOpen: (open: boolean) => void
  inlineImage: TerminalMenuInlineImage | null
  point: { x: number; y: number }
  menuOpenedAtRef: React.RefObject<number>
  onContextMenuCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  onMouseDownCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  onPaneTitleContextMenu: (event: React.MouseEvent<HTMLElement>, paneId: number) => void
}

export function useTerminalContextMenuTrigger({
  managerRef,
  containerRef,
  contextPaneIdRef,
  rightClickToPaste,
  pasteResolvedPane
}: UseTerminalContextMenuTriggerDeps): TerminalContextMenuTrigger {
  const menuOpenedAtRef = useRef(0)
  const [open, setMenuOpen] = useState(false)
  const [inlineImage, setInlineImage] = useState<TerminalMenuInlineImage | null>(null)
  const inlineImageRef = useRef<TerminalMenuInlineImage | null>(null)
  const replaceInlineImage = useCallback((image: TerminalMenuInlineImage | null) => {
    inlineImageRef.current?.release()
    inlineImageRef.current = image
    setInlineImage(image)
  }, [])
  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        replaceInlineImage(null)
      }
      setMenuOpen(nextOpen)
    },
    [replaceInlineImage]
  )
  useEffect(() => () => inlineImageRef.current?.release(), [])
  const [point, setPoint] = useState({ x: 0, y: 0 })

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
  }, [open, setOpen])

  const openContextMenu = (
    event: React.MouseEvent<HTMLElement>,
    clickedPaneId: number | null,
    boundsElement: HTMLElement,
    inlineImageAllowed: boolean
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

    const paneId = clickedPane?.id
    const container = clickedPane?.container
    const terminal = clickedPane?.terminal
    const position =
      inlineImageAllowed &&
      event.target instanceof Node &&
      terminal?.element?.contains(event.target)
        ? getTerminalBufferPositionForMouseEvent(terminal, event.nativeEvent)
        : null
    const image =
      terminal && position
        ? captureTerminalInlineImageCell(terminal, position.x - 1, position.y - 1)
        : null
    if (image && terminal && container && paneId !== undefined) {
      // A menu can outlive its pane, and another pane can reuse its numeric id.
      const isCurrent = (): boolean =>
        managerRef.current === manager &&
        useAppStore.getState().activeModal === 'none' &&
        container.isConnected &&
        terminal.element?.checkVisibility({ checkVisibilityCSS: true }) === true &&
        !container.closest('[inert]') &&
        !paneIsCoveredByNativeChat({ container }) &&
        manager
          .getPanes()
          .some(
            (pane) =>
              pane.id === paneId && pane.terminal === terminal && pane.container === container
          )
      replaceInlineImage({
        ...image,
        getActivePaneId: () => manager.getActivePane()?.id ?? null,
        isCurrent,
        restoreFocus: () => {
          if (isCurrent()) {
            focusPaneIfFocusUnclaimed({ container, terminal })
          }
        }
      })
    } else {
      image?.release()
      replaceInlineImage(null)
    }
    menuOpenedAtRef.current = Date.now()
    const bounds = boundsElement.getBoundingClientRect()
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
    inlineImage,
    point,
    menuOpenedAtRef,
    onContextMenuCapture,
    onMouseDownCapture,
    onPaneTitleContextMenu
  }
}
