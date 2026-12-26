import { useEffect } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatToolCallBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { getNativeChatMessageTimeFormatter } from '#shared/native-chat/transcript/messages/native-chat-message-time'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  type NativeChatMcpIdentity,
  formatToolDuration,
  mcpToolIdentity,
  toolCallDurationMs,
  toolWebSearchResults
} from '../../../../../../shared/native-chat/tools/native-chat-tool-identity'

export function NativeChatToolName({
  name,
  mcpIdentity
}: {
  name: string
  mcpIdentity?: NativeChatMcpIdentity
}): React.JSX.Element {
  const identity = mcpToolIdentity(name, mcpIdentity)
  return identity ? (
    <span title={name} className="inline-flex min-w-0 items-center gap-1.5">
      <span className="truncate">{identity.server}</span>
      <span className="font-normal text-chat-foreground-faint">/</span>
      <span className="truncate font-normal">{identity.tool}</span>
    </span>
  ) : (
    <>{name}</>
  )
}

// Client-clock first-sighting anchors: mounted rows keep their anchor when the 256-entry cap evicts idle ones.
const runningToolAnchors = new Map<string, { anchor: number; active: number }>()
const MAX_RUNNING_TOOL_ANCHORS = 256

function runningToolAnchor(key: string): number {
  const existing = runningToolAnchors.get(key)
  if (existing !== undefined) {
    return existing.anchor
  }
  for (const [oldest, entry] of runningToolAnchors) {
    if (runningToolAnchors.size < MAX_RUNNING_TOOL_ANCHORS) {
      break
    }
    if (entry.active === 0) {
      runningToolAnchors.delete(oldest)
    }
  }
  const anchor = Date.now()
  runningToolAnchors.set(key, { anchor, active: 0 })
  return anchor
}

/** Mounted only by running rows with a start stamp, so settled rows hold no 1s subscription. */
function NativeChatRunningToolElapsed({ anchorKey }: { anchorKey: string }): React.JSX.Element {
  const t = useTranslate()
  const anchor = runningToolAnchor(anchorKey)
  useEffect(() => {
    const entry = runningToolAnchors.get(anchorKey)
    if (!entry) {
      return
    }
    entry.active += 1
    return () => {
      entry.active = Math.max(0, entry.active - 1)
    }
  }, [anchorKey])
  const elapsed = useNowSnapshot(
    1_000,
    (now) => formatNativeChatDuration(Math.max(0, now - anchor) / 1000, t),
    true
  )
  return <span>{elapsed}</span>
}

export function NativeChatCommandMetadata({
  block,
  messageId
}: {
  block: NativeChatToolCallBlock
  messageId?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const duration = formatToolDuration(toolCallDurationMs(block), t)
  const exitCode = Number.isSafeInteger(block.exitCode) ? block.exitCode : undefined
  const startedAt =
    typeof block.startedAt === 'number' && Number.isFinite(block.startedAt) && block.startedAt > 0
      ? block.startedAt
      : undefined
  const liveElapsed = block.state === 'running' && startedAt !== undefined
  const showDuration = liveElapsed || duration !== null
  if (startedAt === undefined && exitCode === undefined && !showDuration) {
    return null
  }
  const date = startedAt !== undefined ? new Date(startedAt) : null
  const formatter = date ? getNativeChatMessageTimeFormatter(intlLocale) : null
  const startLabel = date && formatter ? formatter.formatTimeOfDay(date) : null
  const fullStartLabel = date && formatter ? formatter.formatFull(date) : undefined

  return (
    <span className="ml-auto flex shrink-0 gap-1.5 pl-2 font-sans text-xs tabular-nums text-chat-foreground-faint">
      {startLabel && date && fullStartLabel ? (
        <Tooltip>
          <TooltipTrigger asChild aria-describedby={undefined}>
            <time dateTime={date.toISOString()} aria-label={fullStartLabel}>
              {startLabel}
            </time>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {fullStartLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {startLabel && exitCode !== undefined ? <span aria-hidden="true">·</span> : null}
      {exitCode !== undefined ? (
        <span className={cn(exitCode !== 0 && 'text-destructive')}>
          {t('components.native-chat.tool.exitCode', 'exit {{value0}}', {
            value0: exitCode
          })}
        </span>
      ) : null}
      {(startLabel !== null || exitCode !== undefined) && showDuration ? (
        <span aria-hidden="true">·</span>
      ) : null}
      {showDuration ? (
        liveElapsed && startedAt !== undefined ? (
          <NativeChatRunningToolElapsed
            anchorKey={`${messageId ?? 'unknown'}:${block.callId ?? block.name}:${startedAt}`}
          />
        ) : (
          <span>{duration}</span>
        )
      ) : null}
    </span>
  )
}

export function NativeChatSearchResults({
  results
}: {
  results: NativeChatToolCallBlock['webSearchResults']
}): React.JSX.Element | null {
  const onLinkClick = useNativeChatLinkClick()
  const hits = toolWebSearchResults(results)
  if (hits.length === 0) {
    return null
  }
  return (
    <ul className="space-y-0.5 rounded-lg border border-chat-code-border bg-chat-code-surface p-2 font-mono text-xs text-chat-foreground">
      {hits.map((hit) => (
        <li key={hit.url} className="min-w-0">
          <a
            href={hit.url}
            target="_blank"
            rel="noreferrer"
            className="block truncate text-chat-foreground underline underline-offset-2 hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(event) => {
              event.stopPropagation()
              onLinkClick?.(event, hit.url)
            }}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.stopPropagation()
                onLinkClick?.(event, hit.url)
              }
            }}
          >
            {hit.title}
            {hit.title !== hit.url ? (
              <span className="ml-1.5 text-xs text-chat-foreground-faint">{hit.url}</span>
            ) : null}
          </a>
        </li>
      ))}
    </ul>
  )
}
