import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleAlert, ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { workerDockScrollFade } from '@/components/native-chat/tools/tasks/dock/worker-dock-scroll-anchor'
import { useTranslate } from '@/i18n/use-translate'
import { agentCliProductName } from './agent-cli-product-name'
import { copyAgentCliUpdateCommand } from '../status-bar/updates/AgentCliUpdateList'
import type {
  AgentCliManualUpdate,
  AgentCliUpdateAgent
} from '../../../../shared/agent-launch/installation/agent-cli-update'
import { agentCliReleaseNotesUrl } from '../../../../shared/agent-launch/installation/agent-cli-release-notes'
import {
  openAppHttpLink,
  openAppHttpLinkFromAnchor
} from '@/lib/browser/navigation/app-http-link-open'

const COPIED_MS = 1200

/** One CLI in the toast's list. */
export type AgentCliUpdateToastItem = {
  key: string
  /** Heading shown before the first row of a host; null when no host heading is needed. */
  hostLabel: string | null
  agent: AgentCliUpdateAgent
  from: string
  to: string
  status: 'idle' | 'queued' | 'running' | 'failed' | 'done'
  /** Set for a CLI Orca can't update: a command, update page, or explanation when neither applies. */
  manual: AgentCliManualUpdate | null
  onOpenFailure?: () => void
}

function Heading({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="px-2 pt-2 pb-1 text-2xs font-medium text-muted-foreground">{children}</div>
}

function CopyButton({ command }: { command: string }): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
      }
    },
    []
  )
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="-my-1"
      onClick={() =>
        void copyAgentCliUpdateCommand(command, t, { announce: false }).then((ok) => {
          if (!ok) {
            return
          }
          setCopied(true)
          if (timer.current !== null) {
            window.clearTimeout(timer.current)
          }
          timer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
        })
      }
    >
      {/* Polite, so screen readers hear Copied as the toast would have said it. */}
      <span aria-live="polite">
        {copied ? t('agentCliUpdate.copied', 'Copied') : t('agentCliUpdate.copyCommand', 'Copy')}
      </span>
    </Button>
  )
}

function OpenButton({ url }: { url: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="-my-1"
      aria-label={t('agentCliUpdate.openInstructions', 'Open update instructions')}
      onClick={(event) => openAppHttpLink(url, { event })}
    >
      {t('agentCliUpdate.open', 'Open')}
    </Button>
  )
}

function Status({ item }: { item: AgentCliUpdateToastItem }): React.JSX.Element | null {
  const t = useTranslate()
  if (item.manual) {
    if ('message' in item.manual) {
      return null
    }
    return 'url' in item.manual ? (
      <OpenButton url={item.manual.url} />
    ) : (
      <CopyButton command={item.manual.command} />
    )
  }
  switch (item.status) {
    case 'queued':
      return (
        <span className="text-xs text-muted-foreground">
          {t('agentCliUpdate.queued', 'Queued')}
        </span>
      )
    case 'running':
      return (
        <Loader2 className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" />
      )
    case 'done':
      return <Check className="size-3.5 text-status-success" />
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
              aria-label={t('agentCliUpdate.failedChipLabel', 'Update failed: view error')}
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
  const product = agentCliProductName(item.agent, t, 'short')
  const target = item.hostLabel
    ? t('agentCliUpdate.cliOnHost', '{{cli}} on {{host}}', { cli: product, host: item.hostLabel })
    : product
  const versions = t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
    installed: item.from,
    latest: item.to
  })
  const releaseNotesUrl = agentCliReleaseNotesUrl(item.agent)
  const releaseNotesLabel = t('agentCliUpdate.releaseNotes', 'Release notes')
  const releaseNotesTitle = t('agentCliUpdate.releaseNotesTitle', 'Release notes ({{versions}})', {
    versions
  })
  return (
    <div className="flex h-8 items-center gap-2.5 px-2">
      <span className="min-w-0 flex-1 truncate text-[13px]">{product}</span>
      <a
        href={releaseNotesUrl}
        target="_blank"
        rel="noopener noreferrer"
        dir="ltr"
        aria-label={t('statusBar.attention.actionFor', '{{action}}, {{name}}', {
          action: releaseNotesLabel,
          name: target
        })}
        title={releaseNotesTitle}
        onClick={openAppHttpLinkFromAnchor}
        className="inline-flex shrink-0 items-center gap-0.5 rounded text-xs whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span>{versions}</span>
        <ExternalLink className="size-2.5 shrink-0 opacity-70" aria-hidden="true" />
      </a>
      {/* One fixed trailing column in every state, so versions end on the same edge. */}
      <span className="flex w-14 shrink-0 justify-end">
        <Status item={item} />
      </span>
    </div>
  )
}

function Rows({ items }: { items: readonly AgentCliUpdateToastItem[] }): React.JSX.Element {
  return (
    <>
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {item.hostLabel && item.hostLabel !== items[index - 1]?.hostLabel ? (
            <Heading>{item.hostLabel}</Heading>
          ) : null}
          <Row item={item} />
        </Fragment>
      ))}
    </>
  )
}

/** Updatable CLIs first, then the ones the user updates by hand; scrolls inside the toast. */
function ListBody({
  items: buildItems
}: {
  items: () => readonly AgentCliUpdateToastItem[]
}): React.JSX.Element {
  const t = useTranslate()
  const items = buildItems()
  const auto = items.filter((item) => !item.manual)
  const manual = items.filter((item) => item.manual)
  const [fade, setFade] = useState<string | undefined>(undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const refade = (): void =>
    setFade(viewport.current ? workerDockScrollFade(viewport.current) : undefined)
  useLayoutEffect(() => {
    setFade(viewport.current ? workerDockScrollFade(viewport.current) : undefined)
  }, [items.length])
  return (
    <>
      <div className="mx-2 mt-2 border-t border-border" />
      <div
        ref={viewport}
        className="max-h-[300px] scroll-py-1 overflow-y-auto pt-1 scrollbar-sleek"
        // Fades the edge rows continue past, so a clipped row or heading reads as more below.
        style={{ maskImage: fade }}
        onScroll={refade}
      >
        <Rows items={auto} />
        {manual.length > 0 ? (
          <>
            <Heading>{t('agentCliUpdate.manualSection', 'Manual')}</Heading>
            <Rows items={manual} />
          </>
        ) : null}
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
        <ListBody items={items} />
      </CollapsibleContent>
    </Collapsible>
  )
}
