import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleAlert, CircleHelp, Loader2, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { workerDockScrollFade } from '@/components/native-chat/tools/tasks/dock/worker-dock-scroll-anchor'
import { useTranslate } from '@/i18n/use-translate'
import { agentCliProductName } from './agent-cli-product-name'
import { copyAgentCliUpdateCommand } from '../status-bar/updates/AgentCliUpdateList'
import type { AgentCliUpdateAgent } from '../../../../shared/agent-launch/installation/agent-cli-update'

const COPIED_MS = 1200

/** One CLI in the toast's list. */
export type AgentCliUpdateToastItem = {
  key: string
  hostKey?: string
  /** Heading shown before the first row of a host; null when no host heading is needed. */
  hostLabel: string | null
  agent: AgentCliUpdateAgent
  from: string
  to: string
  status: 'idle' | 'queued' | 'running' | 'failed' | 'done' | 'unknown' | 'offline' | 'blocked'
  /** Set for a CLI Orca can't update: the command the user runs in a terminal. */
  manualCommand: string | null
  onOpenFailure?: () => void
}

function Heading({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="px-2 pt-2 pb-1 text-2xs font-medium text-muted-foreground max-[319px]:px-1">
      {children}
    </div>
  )
}

function CopyButton({
  command,
  item
}: {
  command: string
  item: AgentCliUpdateToastItem
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
      }
    },
    []
  )
  const cli = agentCliProductName(item.agent, t, 'short')
  const host = item.hostLabel ?? item.hostKey
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-my-1 -mr-2"
          aria-label={
            item.hostKey && host
              ? t('agentCliUpdate.copyForHost', 'Copy {{cli}} command for {{host}}', { cli, host })
              : t('agentCliUpdate.copyForLocal', 'Copy {{cli}} command for this computer', { cli })
          }
          onClick={() => {
            const id = ++request.current
            void copyAgentCliUpdateCommand(command, t, { announce: false }).then((ok) => {
              if (!ok || request.current !== id) {
                return
              }
              setCopied(true)
              if (timer.current !== null) {
                window.clearTimeout(timer.current)
              }
              timer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
            })
          }}
        >
          <span aria-live="polite">
            {copied
              ? t('agentCliUpdate.copied', 'Copied')
              : t('agentCliUpdate.copyCommand', 'Copy')}
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {item.status === 'unknown'
          ? t('agentCliUpdate.runUnconfirmed', 'Run once no update is still running')
          : item.hostKey && host
            ? t('agentCliUpdate.runInHostTerminal', 'Run in {{host}} terminal', { host })
            : t('agentCliUpdate.runInLocalTerminal', 'Run in local terminal')}
      </TooltipContent>
    </Tooltip>
  )
}

function Status({ item }: { item: AgentCliUpdateToastItem }): React.JSX.Element | null {
  if (!item.manualCommand || item.status === 'blocked') {
    return <StatusIndicator item={item} />
  }
  const copy = <CopyButton key={item.manualCommand} command={item.manualCommand} item={item} />
  // An unconfirmed or failed attempt keeps its status beside the command; copying proves nothing.
  return item.status === 'unknown' || item.status === 'failed' ? (
    <span className="flex items-center gap-2.5">
      <StatusIndicator item={item} />
      {copy}
    </span>
  ) : (
    copy
  )
}

function StatusIndicator({ item }: { item: AgentCliUpdateToastItem }): React.JSX.Element | null {
  const t = useTranslate()
  switch (item.status) {
    case 'queued':
      return (
        <span className="text-xs text-muted-foreground">
          {t('agentCliUpdate.queued', 'Queued')}
        </span>
      )
    case 'running':
      return (
        <Loader2
          role="img"
          aria-label={t('agentCliUpdate.updating', 'Updating…')}
          className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none"
        />
      )
    case 'done':
      return (
        <Check
          role="img"
          aria-label={t('agentCliUpdate.updated', 'Updated')}
          className="size-3.5 text-status-success"
        />
      )
    case 'unknown':
    case 'offline': {
      const Icon = item.status === 'offline' ? WifiOff : CircleHelp
      const label =
        item.status === 'offline'
          ? t('agentCliUpdate.hostOffline', 'Host offline')
          : t('agentCliUpdate.notConfirmed', 'Not confirmed')
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex text-muted-foreground">
              <Icon aria-hidden className="size-3.5" />
              <span className="sr-only">{label}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">{label}</TooltipContent>
        </Tooltip>
      )
    }
    case 'blocked':
    case 'failed':
      return item.onOpenFailure ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-destructive"
              size="icon-xs"
              // The glyph, not the hit area, ends on the column edge.
              className="-mr-[5px]"
              aria-label={t('agentCliUpdate.rowFailureDetails', '{{cli}} update: view error', {
                cli: agentCliProductName(item.agent, t, 'short')
              })}
              onClick={item.onOpenFailure}
            >
              <CircleAlert className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">
            {t('agentCliUpdate.failedChipTooltip', 'Update failed. Click to see details.')}
          </TooltipContent>
        </Tooltip>
      ) : (
        <CircleAlert className="size-3.5 text-destructive" />
      )
    case 'idle':
      return null
  }
}

function Row({ item }: { item: AgentCliUpdateToastItem }): React.JSX.Element {
  const t = useTranslate()
  const versions = t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
    installed: item.from,
    latest: item.to
  })
  return (
    <div className="items-center min-[319px]:flex min-[319px]:h-8 min-[319px]:gap-2.5 min-[319px]:px-2 max-[319px]:grid max-[319px]:h-10 max-[319px]:grid-cols-[minmax(0,1fr)_minmax(3.5rem,auto)] max-[319px]:grid-rows-2 max-[319px]:gap-x-1 max-[319px]:gap-y-0 max-[319px]:px-1">
      <span className="min-w-[88px] flex-1 truncate text-[13px] max-[319px]:col-start-1 max-[319px]:row-start-1">
        {agentCliProductName(item.agent, t, 'short')}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* The installed version gives way first, so the target stays readable. */}
          <span className="flex min-w-0 text-xs text-muted-foreground tabular-nums min-[319px]:max-w-[45%] max-[319px]:col-start-1 max-[319px]:row-start-2 max-[319px]:max-w-full">
            <span className="sr-only">{versions}</span>
            <span aria-hidden className="min-w-0 truncate">
              {item.from}
            </span>
            <span aria-hidden className="shrink-0 whitespace-pre">
              {` → ${item.to}`}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{versions}</TooltipContent>
      </Tooltip>
      <span className="flex min-w-14 shrink-0 justify-end max-[319px]:col-start-2 max-[319px]:row-span-2 max-[319px]:row-start-1">
        <Status item={item} />
      </span>
    </div>
  )
}

function Rows({
  items,
  duplicates
}: {
  items: readonly AgentCliUpdateToastItem[]
  duplicates: ReadonlyMap<string, number>
}): React.JSX.Element {
  return (
    <>
      {items.map((item, index) => {
        const previous = items[index - 1]
        const heading =
          item.hostLabel &&
          (!previous ||
            (item.hostKey ?? item.hostLabel) !== (previous.hostKey ?? previous.hostLabel))
        const suffix = item.hostKey && duplicates.get(item.hostKey)
        return (
          <Fragment key={item.key}>
            {heading ? (
              <Heading>
                <span className="flex min-w-0 gap-1" title={item.hostLabel ?? undefined}>
                  <span className="min-w-0 truncate">{item.hostLabel}</span>
                  {suffix ? <span className="shrink-0">· {suffix}</span> : null}
                </span>
              </Heading>
            ) : null}
            <Row item={item} />
          </Fragment>
        )
      })}
    </>
  )
}

function duplicateHostLabels(items: readonly AgentCliUpdateToastItem[]): Map<string, number> {
  const names = new Map<string, Set<string>>()
  for (const { hostKey, hostLabel } of items) {
    if (hostKey && hostLabel) {
      const matches = names.get(hostLabel) ?? new Set<string>()
      matches.add(hostKey)
      names.set(hostLabel, matches)
    }
  }
  const duplicates = new Map<string, number>()
  for (const matches of names.values()) {
    if (matches.size > 1) {
      ;[...matches].sort().forEach((key, index) => duplicates.set(key, index + 1))
    }
  }
  return duplicates
}

/** Updatable CLIs first, then the ones the user updates by hand; scrolls inside the toast. */
function ListBody({
  items: buildItems
}: {
  items: () => readonly AgentCliUpdateToastItem[]
}): React.JSX.Element {
  const t = useTranslate()
  const items = buildItems()
  const auto = items.filter((item) => !item.manualCommand)
  const manual = items.filter((item) => item.manualCommand)
  const duplicates = duplicateHostLabels(items)
  const [fade, setFade] = useState<string | undefined>(undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const refade = (): void =>
    setFade(viewport.current ? workerDockScrollFade(viewport.current) : undefined)
  useLayoutEffect(() => {
    const element = viewport.current
    const inner = content.current
    if (!element || !inner) {
      return
    }
    const update = (): void => setFade(workerDockScrollFade(element))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])
  return (
    <>
      <div className="mx-2 mt-2 border-t border-border" />
      <div
        ref={viewport}
        className="max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto pt-1 scrollbar-sleek max-[319px]:max-h-[clamp(6rem,calc(100dvh_-_16rem),300px)]"
        // Fades the edge rows continue past, so a clipped row or heading reads as more below.
        style={{ maskImage: fade }}
        onScroll={refade}
      >
        <div ref={content}>
          <Rows items={auto} duplicates={duplicates} />
          {manual.length > 0 ? (
            <>
              <Heading>{t('agentCliUpdate.manualSection', 'Manual')}</Heading>
              <Rows items={manual} duplicates={duplicates} />
            </>
          ) : null}
        </div>
      </div>
    </>
  )
}

/** Mounts its rows only while open or closing; `items` is called then, so a collapsed list builds none. */
export function AgentCliUpdateToastList({
  open,
  items
}: {
  open: boolean
  items: () => readonly AgentCliUpdateToastItem[]
}): React.JSX.Element {
  return (
    <Collapsible open={open}>
      {/* Inert while closing so focus can't land in rows on their way out. */}
      <CollapsibleContent animation="height" inert={!open}>
        {open ? <ListBody items={items} /> : null}
      </CollapsibleContent>
    </Collapsible>
  )
}
