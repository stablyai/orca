import { useCallback, useState } from 'react'
import { ResizeHandle } from '@/components/pane-resize/PaneSplitResizeHandle'

const DEFAULT_SPLIT_RATIO = 0.45
const NOOP = (): void => {}

// Session-sticky vertical split ratio for the right sidebar's items list + item pane split.
let savedSplitRatio = DEFAULT_SPLIT_RATIO

export function BotItemSplitLayout({
  top,
  bottom
}: {
  top: React.ReactNode
  bottom: React.ReactNode
}): React.JSX.Element {
  const [ratio, setRatio] = useState(savedSplitRatio)
  const onRatioChange = useCallback((next: number) => {
    savedSplitRatio = next
    setRatio(next)
  }, [])
  return (
    <div data-bot-item-split="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        className="flex min-h-0 min-w-0 flex-col overflow-hidden"
        style={{ flex: `${ratio} 1 0%` }}
      >
        {top}
      </div>
      <ResizeHandle
        direction="vertical"
        ratio={ratio}
        gutter
        onResizeStart={NOOP}
        onRatioChange={onRatioChange}
      />
      <div
        className="flex min-h-0 min-w-0 flex-col overflow-hidden"
        style={{ flex: `${1 - ratio} 1 0%` }}
      >
        {bottom}
      </div>
    </div>
  )
}

export function BotItemPaneOrSplit({
  list,
  item,
  split
}: {
  list: React.ReactNode
  item: React.ReactNode
  split: boolean
}): React.JSX.Element {
  if (!item) {
    return <>{list}</>
  }
  return split ? <BotItemSplitLayout top={list} bottom={item} /> : <>{item}</>
}
