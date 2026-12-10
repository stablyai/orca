import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  TrayAgentPanelMenuItem,
  TrayAgentPanelState
} from '../../../../shared/tray-agent-panel/tray-agent-panel-ipc'
import { EMPTY_TRAY_AGENT_PANEL_SNAPSHOT } from '../../../../shared/tray-agent-panel/tray-agent-panel-snapshot'
import { TrayAgentPanelLaneCounts } from './TrayAgentPanelLaneCounts'
import { TrayAgentPanelList } from './TrayAgentPanelList'

const NAV_SELECTOR = '[data-tray-nav]'

function Separator(): React.JSX.Element {
  return <div role="separator" className="tray-panel-separator h-px shrink-0" />
}

function Footer({ menu }: { menu: TrayAgentPanelMenuItem[] }): React.JSX.Element {
  // The classic menu can open with a separator (after the dev label row it drops).
  const items = menu.filter((item, index) => !(item.type === 'separator' && index === 0))
  return (
    <div className="shrink-0 px-1.5 pb-1.5 pt-1">
      {items.map((item, index) =>
        item.type === 'separator' ? (
          <div
            key={`separator-${index}`}
            role="separator"
            className="tray-panel-separator mx-0.5 my-1 h-px"
          />
        ) : (
          <button
            key={item.action}
            type="button"
            data-tray-nav=""
            onClick={() => void window.api.trayPanel.runMenuAction(item.action)}
            className="tray-panel-row flex h-7 w-full items-center rounded-md px-2 text-left text-[13px] text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/60"
          >
            {item.label}
          </button>
        )
      )}
    </div>
  )
}

function moveFocus(root: HTMLElement, step: 1 | -1): void {
  const targets = [...root.querySelectorAll<HTMLElement>(NAV_SELECTOR)]
  if (targets.length === 0) {
    return
  }
  const active = document.activeElement
  const current = active instanceof HTMLElement ? targets.indexOf(active) : -1
  const next = current === -1 ? (step === 1 ? 0 : targets.length - 1) : current + step
  targets[(next + targets.length) % targets.length]?.focus()
}

export function TrayAgentPanel(): React.JSX.Element {
  const t = useTranslate()
  const [state, setState] = useState<TrayAgentPanelState>({
    snapshot: EMPTY_TRAY_AGENT_PANEL_SNAPSHOT,
    menu: []
  })
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let disposed = false
    const offState = window.api.trayPanel.onState(setState)
    void window.api.trayPanel.getState().then((next) => {
      if (next && !disposed) {
        setState(next)
      }
    })
    // Keys work as soon as the panel shows, before any row is focused.
    const focusRoot = (): void => rootRef.current?.focus()
    window.addEventListener('focus', focusRoot)
    return () => {
      disposed = true
      offState()
      window.removeEventListener('focus', focusRoot)
    }
  }, [])

  // Report the natural height; main caps the window and the list scrolls past the cap.
  useLayoutEffect(() => {
    const root = rootRef.current
    const list = listRef.current
    if (!root || !list) {
      return
    }
    const report = (): void => {
      const natural = root.scrollHeight - list.clientHeight + list.scrollHeight
      void window.api.trayPanel.reportHeight(natural)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(root)
    if (list.firstElementChild) {
      observer.observe(list.firstElementChild)
    }
    return () => observer.disconnect()
  }, [state])

  const { snapshot } = state
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          void window.api.trayPanel.close()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (rootRef.current) {
            moveFocus(rootRef.current, event.key === 'ArrowDown' ? 1 : -1)
          }
        }
      }}
      // Content-sized: the window follows the reported height, and the list only shrinks under the cap.
      className="tray-panel-surface flex max-h-screen flex-col overflow-hidden text-popover-foreground outline-none"
    >
      <header className="flex shrink-0 items-center gap-2 px-3.5 pb-2.5 pt-3">
        <h1 className="text-[13px] font-semibold">{t('trayPanel.title', 'Agents')}</h1>
        <TrayAgentPanelLaneCounts counts={snapshot.counts} />
      </header>
      <Separator />
      <div ref={listRef} className="scrollbar-sleek min-h-0 flex-initial overflow-y-auto">
        <TrayAgentPanelList snapshot={snapshot} />
      </div>
      <Separator />
      <Footer menu={state.menu} />
    </div>
  )
}
