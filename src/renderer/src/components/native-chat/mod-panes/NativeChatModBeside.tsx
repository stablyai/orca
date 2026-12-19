import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MOD_CELL_WIDTH } from './mod-pane-tree-style'
import { NativeChatModSite } from './NativeChatModSite'

const GAP = 12

/** The free gutter to the right of the message box (`BesidePrompt`); offered only where there is
 *  one, so nothing of Orca's gives up room. Sits in a positioned box as wide as the composer. */
export function NativeChatModBeside({ isWorking }: { isWorking: boolean }): React.JSX.Element {
  const anchor = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(0)
  useLayoutEffect(() => {
    const element = anchor.current
    const box = element?.offsetParent
    const lane = box?.parentElement
    if (!box || !lane) {
      return
    }
    const observer = new ResizeObserver(() => {
      const free = lane.getBoundingClientRect().right - box.getBoundingClientRect().right - GAP * 2
      setColumns(Math.max(0, Math.min(200, Math.floor(free / MOD_CELL_WIDTH))))
    })
    observer.observe(box)
    observer.observe(lane)
    return () => observer.disconnect()
  }, [])
  const props = useMemo(
    () =>
      columns === 0
        ? null
        : { maxColumns: columns, floatRows: 0, floatColumns: columns, isWorking, view: {} },
    [columns, isWorking]
  )
  return (
    <div
      ref={anchor}
      className="absolute bottom-full left-full w-max font-mono"
      style={{ marginLeft: GAP, maxWidth: columns * MOD_CELL_WIDTH }}
    >
      <NativeChatModSite
        component="BesidePrompt"
        instanceId="beside-prompt"
        props={props}
        className="transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none"
      >
        {() => null}
      </NativeChatModSite>
    </div>
  )
}
