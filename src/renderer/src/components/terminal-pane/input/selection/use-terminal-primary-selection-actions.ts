import React, { useCallback } from 'react'
import {
  armPrimarySelectionNativePasteSuppression,
  isPrimarySelectionEnabled,
  readPrimarySelectionText
} from '@/lib/clipboard/primary-selection/primary-selection'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { resolveTerminalPasteRuntime } from '../paste/terminal-paste-runtime'
import { isTerminalPanePasteTargetCurrent } from '../paste/terminal-paste-target-state'
import { pasteTextIntoTerminalPane } from '../paste/terminal-pane-paste-dispatch'
import { formatTerminalPasteExecutionError } from '../paste/terminal-paste-errors'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'
import { isTerminalLinkAtMouseEvent } from '../../links/http/terminal-url-link-hit-testing'
import { beginMiddleClickAutoscroll } from '@/hooks/app-commands/middle-click-autoscroll'
import { resolveXtermAutoscrollTarget } from './terminal-autoscroll-target'
import { resolveTerminalMiddleClickOwner } from './terminal-middle-click-owner'

function terminalForcesSelectionForClick(event: React.MouseEvent): boolean {
  return navigator.userAgent.includes('Mac') ? event.altKey : event.shiftKey
}

export function useTerminalPrimarySelectionActions({
  tabSurface,
  paneHost,
  errors,
  preferences
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'errors' | 'preferences'>) {
  const { tabId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { setTerminalError } = errors
  const { settingsRef } = preferences
  const terminalShouldHandleMiddleClick = useCallback(
    (target: EventTarget | null): target is Node => {
      if (!(target instanceof Element)) {
        return false
      }
      if (target.closest('[data-terminal-search-root]')) {
        return false
      }
      const editable = target.closest(
        'input, textarea, [contenteditable=""], [contenteditable="true"]'
      )
      return !editable || editable.classList.contains('xterm-helper-textarea')
    },
    []
  )
  // Suppress native paste even when the TUI owns PRIMARY paste, or Chromium inserts it twice (#21762).
  const findTerminalPaneForMiddleClick = useCallback(
    (target: EventTarget | null) => {
      if (!terminalShouldHandleMiddleClick(target)) {
        return null
      }
      const manager = managerRef.current
      if (!manager) {
        return null
      }
      return (
        manager.getPanes().find((pane) => pane.container.contains(target as Node)) ??
        manager.getActivePane() ??
        manager.getPanes()[0] ??
        null
      )
    },
    [terminalShouldHandleMiddleClick, managerRef]
  )
  const handlePrimarySelectionMiddleMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      if (event.button !== 1) {
        return
      }
      const targetPane = findTerminalPaneForMiddleClick(event.target)
      if (!targetPane) {
        return
      }
      const terminal = targetPane.terminal
      const owner = resolveTerminalMiddleClickOwner({
        primaryPasteEnabled: isPrimarySelectionEnabled(),
        mouseTrackingMode: terminal.modes.mouseTrackingMode,
        forceSelection: terminalForcesSelectionForClick(event),
        modified: event.altKey || event.shiftKey || event.metaKey || event.ctrlKey,
        hasSelection: terminal.hasSelection(),
        linkAtPoint: isTerminalLinkAtMouseEvent(terminal, event.nativeEvent),
        middleClickBehavior: settingsRef.current?.terminalUrlMiddleClickBehavior ?? 'open'
      })
      if (owner === 'autoscroll') {
        // Split chrome sits outside pane containers, so the fallback pane must not claim its press.
        if (!(event.target instanceof Node) || !terminal.element?.contains(event.target)) {
          return
        }
        const autoscrollTarget = resolveXtermAutoscrollTarget(terminal)
        if (
          autoscrollTarget &&
          beginMiddleClickAutoscroll({
            scroller: autoscrollTarget.element,
            scrollTarget: autoscrollTarget.scrollTarget,
            clientX: event.clientX,
            clientY: event.clientY
          })
        ) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (!isPrimarySelectionEnabled()) {
        return
      }
      event.preventDefault()
      if (owner === 'link') {
        // Why: the link opens on mouseup and its preventDefault blocks Chromium's paste, so nothing pastes here.
        return
      }
      // Arm suppression for Chromium’s mouseup paste whenever Orca may paste; forward tracking-mode reports unless the selection modifier makes Orca the sole paste owner.
      armPrimarySelectionNativePasteSuppression()
      if (owner === 'tui') {
        return
      }
      const clickedPane = targetPane
      event.stopPropagation()
      clickedPane.terminal.focus()
      void readPrimarySelectionText().then(async (text) => {
        if (!text) {
          return
        }
        const transport = paneTransportsRef.current.get(clickedPane.id)
        const ptyId = transport?.getPtyId() ?? null
        const targetStillMounted = (): boolean =>
          isTerminalPanePasteTargetCurrent({
            manager: managerRef.current,
            paneTransports: paneTransportsRef.current,
            paneId: clickedPane.id,
            leafId: clickedPane.leafId,
            transport,
            ptyId
          })
        const execution = await pasteTextIntoTerminalPane({
          pane: clickedPane,
          text,
          source: 'middle-click',
          ptyId,
          runtime: resolveTerminalPasteRuntime({
            platform: getShortcutPlatform(),
            ptyId,
            transport
          }),
          transport,
          inputKind: 'driving',
          isTargetCurrent: targetStillMounted,
          canContinue: targetStillMounted
        })
        if (execution.status !== 'pasted') {
          setTerminalError(formatTerminalPasteExecutionError(execution.reason))
          return
        }
        recordTerminalUserInputForLeaf(tabId, clickedPane.leafId)
      })
    },
    [
      findTerminalPaneForMiddleClick,
      settingsRef,
      tabId,
      managerRef,
      paneTransportsRef,
      setTerminalError
    ]
  )
  const handlePrimarySelectionAuxClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      if (event.button !== 1 || !isPrimarySelectionEnabled()) {
        return
      }
      const targetPane = findTerminalPaneForMiddleClick(event.target)
      if (!targetPane) {
        return
      }
      event.preventDefault()
      armPrimarySelectionNativePasteSuppression()
      if (
        targetPane.terminal.modes.mouseTrackingMode === 'none' ||
        terminalForcesSelectionForClick(event)
      ) {
        event.stopPropagation()
      }
    },
    [findTerminalPaneForMiddleClick]
  )
  return {
    terminalShouldHandleMiddleClick,
    handlePrimarySelectionMiddleMouseDown,
    handlePrimarySelectionAuxClick
  }
}
