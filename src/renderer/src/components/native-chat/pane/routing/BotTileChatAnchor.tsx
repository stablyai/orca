import { useCallback, useMemo } from 'react'
import { registerTabGroupBody } from '../../../tab-group/retained-pane/tab-group-body-geometry'
import { tabGroupBodyAnchorName } from '../../../tab-group/retained-pane/tab-group-body-anchor'

export function botTileAnchorId(paneId: string): string {
  return `bot-tile:${paneId}`
}

export function BotTileChatAnchor({ paneId }: { paneId: string }): React.JSX.Element {
  const anchorId = botTileAnchorId(paneId)
  const ref = useCallback(
    (node: HTMLDivElement | null) => (node ? registerTabGroupBody(anchorId, node) : undefined),
    [anchorId]
  )
  const style = useMemo(
    () => ({ anchorName: tabGroupBodyAnchorName(anchorId) }) as React.CSSProperties,
    [anchorId]
  )
  return (
    <div
      ref={ref}
      style={style}
      className="flex-1 min-w-0 min-h-0"
      data-bot-tile-chat-anchor={paneId}
    />
  )
}
