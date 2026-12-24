import './assets/main.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Bell, CircleAlert, CircleCheck } from 'lucide-react'
import type { AgentPopup, AgentPopupHost } from '../../shared/notifications/agent-popup'
import { AgentTypeIcon } from './components/agent/icons/agent-type-icon'
import { AgentQuestionIcon } from './components/agent/status/AgentQuestionIcon'
import { OrcaLogoSettingsIcon } from './components/settings/page/orca-logo-settings-icon'
import { cn } from './lib/class-names'
import { Card } from './components/ui/card'
import { NoticeCloseButton } from './components/ui/notice-close-button'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window 선언 병합에는 인터페이스가 필요하다.
  interface Window {
    agentPopups: AgentPopupHost
  }
}

const host = window.agentPopups
const lifetime = 5000

function Popup({ card }: { card: AgentPopup }): React.JSX.Element {
  const [paused, setPaused] = useState(false)
  const remaining = useRef(lifetime)

  useEffect(() => {
    if (paused) {
      return
    }
    const started = performance.now()
    const timer = window.setTimeout(() => host.dismiss(card.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current -= performance.now() - started
    }
  }, [card.id, paused])

  return (
    <Card
      size="notice"
      className="relative"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <NoticeCloseButton label={card.closeLabel} onClick={() => host.dismiss(card.id)} />
      <button
        type="button"
        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-4 py-3 text-left hover:bg-(--notice-accent)"
        onClick={() => host.open(card.id)}
      >
        <span className="flex w-full items-center gap-1.5">
          {card.agentType ? (
            <AgentTypeIcon agentType={card.agentType} size={16} className="shrink-0" />
          ) : (
            <Bell className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-sm font-semibold">{card.title}</span>
          {card.status && (
            <span
              className={cn(
                'ml-auto flex max-w-1/2 shrink-0 items-center gap-1 text-xs font-medium',
                card.state === 'input' && 'text-agent-question-text',
                card.state === 'failed' && 'text-destructive',
                card.state === 'complete' && 'text-status-success',
                card.state === 'other' && 'text-muted-foreground'
              )}
            >
              {card.state === 'input' && <AgentQuestionIcon className="size-3.5 shrink-0" />}
              {card.state === 'failed' && <CircleAlert className="size-3.5 shrink-0" />}
              {card.state === 'complete' && <CircleCheck className="size-3.5 shrink-0" />}
              <span className="truncate">{card.status}</span>
            </span>
          )}
        </span>
        <span className="line-clamp-2 w-full text-[13px] leading-[1.45] break-keep text-(--notice-description) wrap-anywhere">
          {card.body}
        </span>
        <span className="mt-0.5 flex w-full items-center gap-1.5 text-xs text-muted-foreground">
          <OrcaLogoSettingsIcon className="size-3.5 shrink-0 opacity-80" />
          <span className="shrink-0">{card.appLabel}</span>
          {card.agentLabel && (
            <span className="max-w-2/5 truncate border-l border-(--notice-border) pl-2">
              {card.agentLabel}
            </span>
          )}
          {card.workspace && (
            <span className="truncate border-l border-(--notice-border) pl-2">
              {card.workspace}
            </span>
          )}
        </span>
      </button>
    </Card>
  )
}

function PopupStack({
  cards,
  revision
}: {
  cards: AgentPopup[]
  revision: number
}): React.JSX.Element {
  const stack = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = stack.current
    if (!node) {
      return
    }
    const resize = (): void => host.fit(revision, node.offsetHeight)
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [revision])
  return (
    <div ref={stack} className="flex flex-col gap-4 p-4" aria-live="polite">
      {cards.map((card) => (
        <Popup key={card.id} card={card} />
      ))}
    </div>
  )
}

const container = document.getElementById('popups')
if (!container) {
  throw new Error('Missing popup container')
}
const root = createRoot(container)
const theme = window.matchMedia('(prefers-color-scheme: dark)')
function applyTheme(): void {
  document.documentElement.classList.toggle('dark', theme.matches)
}
applyTheme()
theme.addEventListener('change', applyTheme)
host.subscribe((cards, revision) => root.render(<PopupStack cards={cards} revision={revision} />))
