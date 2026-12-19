import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { invalidateNativeChatDockFit } from '../pane/dock/native-chat-dock-fit'
import { NativeChatModSitesContext } from './native-chat-mod-panes-context'
import { MOD_CELL_WIDTH } from './mod-pane-tree-style'
import { NativeChatModSite } from './NativeChatModSite'

// Rows of 16px: the share of the pane `max-h-[40cqh]` leaves a usual window.
const BAND_ROWS = 16
const RESIZE_SETTLE_MS = 150
// A row that joins the band fades in; one that is redrawn keeps its key and stays as it is.
const JOINS =
  '[&_[data-native-chat-mod-keyed]]:transition-opacity [&_[data-native-chat-mod-keyed]]:duration-150 [&_[data-native-chat-mod-keyed]]:starting:opacity-0 motion-reduce:[&_[data-native-chat-mod-keyed]]:transition-none'

/** The band mods draw above the composer (`AbovePrompt`); takes no room while none draws. */
export function NativeChatModBand({ isWorking }: { isWorking: boolean }): React.JSX.Element | null {
  const offered = useContext(NativeChatModSitesContext) !== null
  return offered ? <ModBand isWorking={isWorking} /> : null
}

function ModBand({ isWorking }: { isWorking: boolean }): React.JSX.Element {
  const column = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = column.current
    if (!element) {
      return
    }
    const measure = (): void => {
      // A hidden chat measures zero; it keeps the width it had.
      if (element.clientWidth > 0) {
        setColumns(Math.min(1000, Math.max(1, Math.floor(element.clientWidth / MOD_CELL_WIDTH))))
      }
    }
    measure()
    let timer: ReturnType<typeof setTimeout> | undefined
    let height = element.clientHeight
    const observer = new ResizeObserver(() => {
      if (element.clientHeight !== height) {
        height = element.clientHeight
        invalidateNativeChatDockFit(element)
      }
      clearTimeout(timer)
      timer = setTimeout(measure, RESIZE_SETTLE_MS)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [])
  const props = useMemo(
    () =>
      columns === null
        ? null
        : {
            hasSurvey: false,
            isCollapsed: false,
            isWorking,
            maxRows: BAND_ROWS,
            bodyColumns: columns,
            scroll: { offset: 0, bodyRows: BAND_ROWS },
            view: {}
          },
    [columns, isWorking]
  )
  return (
    <div data-native-chat-mod-band="" className="@container/mod-band shrink-0 bg-chat-pane">
      <div className="native-chat-composer-gutter">
        <div ref={column} className="mx-auto w-full max-w-(--chat-content-max-width)">
          <NativeChatModSite
            component="AbovePrompt"
            instanceId="above-prompt"
            props={props}
            columns={columns ?? undefined}
            className={cn(
              'scrollbar-sleek max-h-[40cqh] overflow-auto pt-2',
              'transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
              JOINS
            )}
          >
            {() => null}
          </NativeChatModSite>
        </div>
      </div>
    </div>
  )
}
