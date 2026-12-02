import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, PanelsTopLeft } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBotSoulDescription } from '@/components/bots/bot-soul-description'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { closeGentBotsScreen } from './gent-bots-view'
import { gentBotRole } from './gent-bot-role'
import { useGentBotEntries, useGentBotPicks, type GentBotEntry } from './use-gent-bot-entries'
import { GentBotFace } from './GentBotFace'
import { useGentBotShapeState } from './use-gent-bot-shape-state'
import { useGentBotShape } from './gent-bot-faces'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import './gent-bots.css'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron's drag-region property is missing from React's CSS types.
const NO_DRAG = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

type ChatColumn = { left: number; width: number }

/** The Bots screen's header, in the window's titlebar strip: Back over the list, the open bot's
 *  pill centred over its chat as Grok Bot's is, and the workspace-view button at the end. */
export function GentBotsTitlebar(): React.JSX.Element {
  const entries = useGentBotEntries()
  const { selected } = useGentBotPicks(entries)
  const stripRef = useRef<HTMLDivElement>(null)
  const column = useGentChatColumn(stripRef)
  return (
    <div ref={stripRef} className="gent-bots-titlebar">
      <div className="gent-bots-titlebar-lead" style={{ width: column.left }}>
        <GentTitlebarButton label="Back to workspaces" onClick={closeGentBotsScreen}>
          <ArrowLeft className="size-4" />
        </GentTitlebarButton>
      </div>
      {selected ? <GentChatTitle entry={selected} column={column} /> : null}
    </div>
  )
}

function GentChatTitle({
  entry,
  column
}: {
  entry: GentBotEntry
  column: ChatColumn
}): React.JSX.Element {
  const { bot, home } = entry
  const description = useBotSoulDescription({ bot, folderPath: home.folderPath })
  const role = gentBotRole(description)
  const shapeState = useGentBotShapeState(folderWorkspaceKey(home.id), {
    shape: useGentBotShape(bot) !== null,
    unread: false,
    quiet: bot.paused
  })
  return (
    <>
      <div className="gent-bots-titlebar-center" style={column}>
        <h1
          className="gent-chat-title"
          style={NO_DRAG}
          title={description ? `${bot.name} · ${description}` : bot.name}
        >
          <GentBotFace bot={bot} state={shapeState} className="gent-chat-title-avatar" />
          <span className="gent-chat-title-name">{bot.name}</span>
          {role ? <span className="gent-chat-title-role">{role}</span> : null}
        </h1>
      </div>
      <span className="flex-1" />
      <GentTitlebarButton
        label={`Open ${bot.name} in the workspace view`}
        onClick={() => void openBotHomeTab(bot)}
      >
        <PanelsTopLeft className="size-4" />
      </GentTitlebarButton>
    </>
  )
}

function GentTitlebarButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="gent-bots-round-button gent-bots-titlebar-button"
          style={NO_DRAG}
          aria-label={label}
          onClick={onClick}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Where the chat column sits along the strip, so Back stays over the list and the pill over the chat. */
function useGentChatColumn(stripRef: React.RefObject<HTMLDivElement | null>): ChatColumn {
  const [column, setColumn] = useState<ChatColumn>({ left: 0, width: 0 })
  useLayoutEffect(() => {
    const measure = (): void => {
      const strip = stripRef.current?.getBoundingClientRect()
      const chat = document.querySelector('[data-gent-chat-column]')?.getBoundingClientRect()
      if (strip && chat) {
        const left = Math.max(0, chat.left - strip.left)
        const width = Math.max(0, Math.min(chat.right, strip.right) - strip.left - left)
        setColumn((now) => (now.left === left && now.width === width ? now : { left, width }))
      }
    }
    measure()
    // The page is lazy and its list narrows below 760px, so follow the page's own size too.
    const observer = new ResizeObserver(measure)
    const page = document.querySelector('.gent-bots')
    if (page) {
      observer.observe(page)
    }
    window.addEventListener('gent-bots-layout', measure)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('gent-bots-layout', measure)
      window.removeEventListener('resize', measure)
    }
  }, [stripRef])
  return column
}
