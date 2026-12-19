import { useCallback, useMemo, useRef, useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import TerminalContextMenu, { type TerminalContextMenuProps } from './TerminalContextMenu'

const noop = () => {}
const defaults = {
  canClosePane: false,
  closePaneLabel: '',
  canExpandPane: false,
  menuPaneIsExpanded: false,
  onCopy: noop,
  addToChat: null,
  onSelectAll: noop,
  onPaste: noop,
  onSplitRight: noop,
  onSplitDown: noop,
  keybindings: {},
  canEqualizePaneSizes: false,
  onEqualizePaneSizes: noop,
  onClosePane: noop,
  onClearScreen: noop,
  onResetTerminal: noop,
  canContinueAgentSessionInNewSession: false,
  onContinueAgentSessionInNewSession: noop,
  onForkAgentSession: noop,
  canToggleNativeChat: false,
  isNativeChatView: false,
  onToggleNativeChat: noop,
  canResumeInNewNativeChat: false,
  onResumeInNewNativeChat: noop,
  onCopyAgentSessionContext: noop,
  quickCommandHosts: [],
  quickCommandHostLoadFailed: false,
  quickCommandHostOwnershipPending: false,
  quickCommandRepoLabel: null,
  onQuickCommand: noop,
  onAddQuickCommand: noop,
  onToggleExpand: noop,
  onSetTitle: noop,
  onClearPaneTitle: noop,
  canClearPaneTitle: false,
  onCopyTerminalId: noop,
  onCopyPaneId: noop,
  canCopyAgentSessionId: false,
  onCopyAgentSessionId: noop
} satisfies Partial<TerminalContextMenuProps>

function Fixture(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState('idle')
  const [canvasRead, setCanvasRead] = useState(false)
  const activePaneId = useRef(1)
  const menuOpenedAt = useRef(0)
  const paneA = useRef<HTMLButtonElement>(null)
  const restorePaneA = useCallback(() => {
    if (document.activeElement === document.body) {
      paneA.current?.focus()
    }
  }, [])
  const image = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 4
    const context = canvas.getContext('2d')
    context?.fillRect(0, 0, 4, 4)
    return {
      hasCanvas: () => true,
      readCanvas: () => {
        setCanvasRead(true)
        return canvas
      },
      retain: () => {
        setCanvasRead(false)
        setSelection('retained')
        return () => setSelection('released')
      },
      release: noop,
      getActivePaneId: () => activePaneId.current,
      isCurrent: () => true,
      restoreFocus: restorePaneA
    }
  }, [restorePaneA])
  return (
    <div className="relative flex gap-2 p-4">
      <button
        ref={paneA}
        onClick={() => {
          activePaneId.current = 1
          setOpen(true)
        }}
      >
        Open pane A menu
      </button>
      <button
        data-testid="activate-pane-b"
        onClick={(event) => {
          activePaneId.current = 2
          event.currentTarget.blur()
        }}
      >
        Activate pane B before focus
      </button>
      <output aria-label="Image handoff">{selection}</output>
      <output aria-label="Canvas read">{String(canvasRead)}</output>
      <TerminalContextMenu
        {...defaults}
        open={open}
        inlineImage={open ? image : null}
        onOpenChange={setOpen}
        menuPoint={{ x: 300, y: 40 }}
        menuOpenedAtRef={menuOpenedAt}
        onRestoreTerminalFocus={restorePaneA}
      />
    </div>
  )
}

export const inlineImageOwner = defineFixture({ width: 660, render: () => <Fixture /> })
