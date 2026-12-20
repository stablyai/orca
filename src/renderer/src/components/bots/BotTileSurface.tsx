import { useTranslate } from '@/i18n/use-translate'
import {
  getWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useBotHostDown } from '@/lib/bot-host-views'
import { BotTileOtherWindow } from './BotTileOtherWindow'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useLiveWorkspaceStatuses } from './use-bot-worker-statuses'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PanelRightOpen, PanelTopOpen, X } from 'lucide-react'
import { BotAvatar } from './BotAvatar'
import { BotHomeChat } from './BotHomeChat'
import { BotTileChatAnchor } from '../native-chat/pane/routing/BotTileChatAnchor'
import { ResizeHandle } from '../pane-resize/PaneSplitResizeHandle'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { appStoreActions } from '@/store/actions'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import {
  botTileLeaves,
  type BotTileLayoutNode,
  type BotTileLeaf,
  type BotTilePath
} from '../../../../shared/bots/bot-tile-layout'
import type { TabGroupSplitDirection } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  botTileCanSplit,
  closeBotTile,
  focusBotTile,
  openBotTile,
  resizeBotTile,
  setBotTileSize,
  useBotTileState
} from './bot-tile-state'

function TilePane({
  leaf,
  bots,
  focused
}: {
  leaf: BotTileLeaf
  bots: readonly Bot[]
  focused: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
  const workspaceId = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const ownership = useWindowOwnershipIndex()
  const windowKey =
    workspaceId && bot ? getWorkspaceMarkerWindowKey(workspaceId, bot.hostId, ownership) : null
  const hostDown = useBotHostDown(leaf.hostId)
  const workspaceIds = useMemo(() => (workspaceId ? [workspaceId] : []), [workspaceId])
  const statuses = useLiveWorkspaceStatuses(workspaceIds)
  const status = workspaceId ? statuses.get(workspaceId) : undefined
  const pane = useRef<HTMLDivElement>(null)
  const [, setSizeRevision] = useState(0)
  useEffect(() => {
    const node = pane.current
    if (!node) {
      return
    }
    const measure = (): void => {
      const rect = node.getBoundingClientRect()
      setBotTileSize(leaf.paneId, rect.width, rect.height)
      setSizeRevision((value) => value + 1)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [leaf.paneId])
  const focus = useCallback(() => {
    if (
      bot &&
      !windowKey &&
      appStoreActions.setActiveWorktree(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)
    ) {
      focusBotTile(leaf.paneId)
    }
  }, [bot, leaf.paneId, windowKey])
  return (
    <div
      ref={pane}
      className="flex flex-1 flex-col min-h-0 min-w-0 overflow-hidden"
      data-bot-tile-pane={leaf.paneId}
      data-focused={focused || undefined}
      onPointerDown={focus}
    >
      {bot && !windowKey && <BotHomeChat workspaceId={folderWorkspaceKey(bot.folderWorkspaceId)} />}
      <div className="flex h-pane-card-header shrink-0 items-center gap-2 border-b border-border px-2 text-2xs">
        {bot && <BotAvatar bot={bot} className="size-5 rounded text-2xs" />}
        {status && <StatusIndicator status={status} />}
        <span className="min-w-0 flex-1 truncate">
          {bot?.name ?? t('bots.tiles.botUnavailable', 'Bot unavailable')}
        </span>
        {bot?.hostId !== 'local' && <span className="text-muted-foreground">{bot?.hostId}</span>}
        {bot &&
          (['horizontal', 'vertical'] as const).map((direction) => (
            <SplitPicker
              key={direction}
              bot={bot}
              bots={bots}
              paneId={leaf.paneId}
              direction={direction}
            />
          ))}
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('bots.tiles.closePane', 'Close pane')}
          onClick={() => closeBotTile(leaf.paneId, bots)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {windowKey && bot ? (
        <BotTileOtherWindow windowKey={windowKey} bot={bot} />
      ) : hostDown ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {t('bots.tiles.hostUnavailable', 'Host unavailable')}
        </div>
      ) : (
        <BotTileChatAnchor paneId={leaf.paneId} />
      )}
    </div>
  )
}

function SplitPicker({
  bot,
  bots,
  paneId,
  direction
}: {
  bot: Bot
  bots: readonly Bot[]
  paneId: string
  direction: TabGroupSplitDirection
}): React.JSX.Element {
  const t = useTranslate()
  const right = direction === 'horizontal'
  const label = right
    ? t('bots.tiles.splitRight', 'Split right')
    : t('bots.tiles.splitBelow', 'Split below')
  const canSplit = botTileCanSplit(paneId, direction)
  const state = useBotTileState()
  const ownership = useWindowOwnershipIndex()
  const elsewhere = (item: Bot): boolean =>
    Boolean(
      getWorkspaceMarkerWindowKey(
        folderWorkspaceKey(item.folderWorkspaceId),
        item.hostId,
        ownership
      )
    )
  const tiled = botTileLeaves(state.root)
  const existing = (item: Bot): boolean =>
    tiled.some((leaf) => leaf.botId === item.id && leaf.hostId === item.hostId)
  const enabled =
    canSplit ||
    bots.some(
      (item) =>
        !elsewhere(item) && existing(item) && (item.id !== bot.id || item.hostId !== bot.hostId)
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          disabled={!enabled}
          title={enabled ? label : t('bots.tiles.tooSmall', 'Pane is too small to split')}
          aria-label={label}
        >
          {right ? <PanelRightOpen className="size-3.5" /> : <PanelTopOpen className="size-3.5" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {bots
          .filter((item) => item.id !== bot.id || item.hostId !== bot.hostId)
          .map((item) => (
            <DropdownMenuItem
              key={`${item.hostId}:${item.id}`}
              disabled={elsewhere(item) || (!canSplit && !existing(item))}
              title={
                elsewhere(item)
                  ? t('bots.tiles.openInAnotherWindow', 'Open in another window')
                  : undefined
              }
              onSelect={() => openBotTile(bot, item, direction)}
            >
              {item.name}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TileNode({
  node,
  path,
  bots,
  focusedPaneId
}: {
  node: BotTileLayoutNode
  path: BotTilePath
  bots: readonly Bot[]
  focusedPaneId: string | null
}): React.JSX.Element {
  if (node.type === 'leaf') {
    return <TilePane leaf={node} bots={bots} focused={node.paneId === focusedPaneId} />
  }
  return (
    <div
      className="flex flex-1 min-h-0 min-w-0 overflow-hidden"
      style={{ flexDirection: node.direction === 'horizontal' ? 'row' : 'column' }}
    >
      <div className="flex min-h-0 min-w-0 overflow-hidden" style={{ flex: `${node.ratio} 1 0%` }}>
        <TileNode
          node={node.first}
          path={[...path, 'first']}
          bots={bots}
          focusedPaneId={focusedPaneId}
        />
      </div>
      <ResizeHandle
        direction={node.direction}
        ratio={node.ratio}
        gutter
        onResizeStart={() => appStoreActions.recordFeatureInteraction('terminal-panes')}
        onRatioChange={(ratio) => resizeBotTile(path, ratio)}
      />
      <div
        className="flex min-h-0 min-w-0 overflow-hidden"
        style={{ flex: `${1 - node.ratio} 1 0%` }}
      >
        <TileNode
          node={node.second}
          path={[...path, 'second']}
          bots={bots}
          focusedPaneId={focusedPaneId}
        />
      </div>
    </div>
  )
}

export function BotTileSurface({
  root,
  bots,
  focusedPaneId
}: {
  root: BotTileLayoutNode
  bots: readonly Bot[]
  focusedPaneId: string | null
}): React.JSX.Element {
  const path = useMemo<BotTilePath>(() => [], [])
  return <TileNode node={root} path={path} bots={bots} focusedPaneId={focusedPaneId} />
}
