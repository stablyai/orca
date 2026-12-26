import { useContext, useEffect, useState } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatToolCallBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { getNativeChatMessageTimeFormatter } from '#shared/native-chat/transcript/messages/native-chat-message-time'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  NativeChatMarkdownImageOwnerContext,
  type NativeChatMarkdownImageOwner
} from '../../media/images/native-chat-markdown-image-owner'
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

// ECMAScript Date representable epoch-ms ceiling (±8.64e15 ms).
const MAX_DATE_MS = 8_640_000_000_000_000

type ToolAnchorScope = {
  /** Mounted running rows: never evicted while count > 0. */
  active: Map<string, { anchor: number; count: number }>
  /** Unmounted (collapsed/virtualized) running rows, LRU-bounded per scope. */
  detached: Map<string, number>
}

// Client-clock first-sighting anchors bucketed by host+session so sessions cannot collide or evict each other.
const toolAnchorScopes = new Map<string, ToolAnchorScope>()
const MAX_ANCHOR_SCOPES = 32
const MAX_DETACHED_ANCHORS_PER_SCOPE = 256

function touchAnchorScope(scopeKey: string): ToolAnchorScope {
  let scope = toolAnchorScopes.get(scopeKey)
  if (scope) {
    toolAnchorScopes.delete(scopeKey)
    toolAnchorScopes.set(scopeKey, scope)
    return scope
  }
  scope = { active: new Map(), detached: new Map() }
  toolAnchorScopes.set(scopeKey, scope)
  pruneIdleAnchorScopes(scopeKey)
  return scope
}

function pruneIdleAnchorScopes(protectedScopeKey?: string): void {
  if (toolAnchorScopes.size <= MAX_ANCHOR_SCOPES) {
    return
  }
  for (const [key, scope] of toolAnchorScopes) {
    if (toolAnchorScopes.size <= MAX_ANCHOR_SCOPES) {
      break
    }
    if (key !== protectedScopeKey && scope.active.size === 0) {
      toolAnchorScopes.delete(key)
    }
  }
}

function peekToolAnchor(scopeKey: string, itemKey: string): number | undefined {
  const scope = toolAnchorScopes.get(scopeKey)
  if (!scope) {
    return undefined
  }
  return scope.active.get(itemKey)?.anchor ?? scope.detached.get(itemKey)
}

function acquireToolAnchor(scopeKey: string, itemKey: string, fallbackAnchor: number): number {
  const scope = touchAnchorScope(scopeKey)
  const active = scope.active.get(itemKey)
  if (active) {
    active.count += 1
    return active.anchor
  }
  const detached = scope.detached.get(itemKey)
  if (detached !== undefined) {
    scope.detached.delete(itemKey)
  }
  const anchor = detached ?? fallbackAnchor
  scope.active.set(itemKey, { anchor, count: 1 })
  return anchor
}

function releaseToolAnchor(scopeKey: string, itemKey: string): void {
  const scope = toolAnchorScopes.get(scopeKey)
  const active = scope?.active.get(itemKey)
  if (!scope || !active) {
    return
  }
  active.count -= 1
  if (active.count > 0) {
    return
  }
  scope.active.delete(itemKey)
  scope.detached.delete(itemKey)
  scope.detached.set(itemKey, active.anchor)
  while (scope.detached.size > MAX_DETACHED_ANCHORS_PER_SCOPE) {
    const oldest = scope.detached.keys().next().value
    if (oldest === undefined) {
      break
    }
    scope.detached.delete(oldest)
  }
  pruneIdleAnchorScopes()
}

function clearToolAnchor(scopeKey: string, itemKey: string): void {
  const scope = toolAnchorScopes.get(scopeKey)
  if (!scope) {
    return
  }
  scope.detached.delete(itemKey)
  if (scope.active.size === 0 && scope.detached.size === 0) {
    toolAnchorScopes.delete(scopeKey)
  }
}

function toolAnchorScopeKey(
  visualOwner: NativeChatVisualOwner | null,
  imageOwner: NativeChatMarkdownImageOwner | null
): string {
  const target = visualOwner?.target ?? imageOwner?.runtimeContext?.target
  const executionHostId = imageOwner?.runtimeContext?.expectedExecutionHostId
  const hostKey =
    target?.kind === 'environment'
      ? `env:${target.environmentId}`
      : executionHostId && executionHostId !== 'local'
        ? `host:${executionHostId}`
        : target?.kind === 'local'
          ? 'local'
          : 'unknown-host'
  const sessionId = visualOwner?.sessionId ?? imageOwner?.sessionId ?? null
  return sessionId ? `${hostKey}:session:${sessionId}` : `${hostKey}:standalone`
}

/** Mounted only by running rows with a start stamp, so settled rows hold no 1s subscription. */
function NativeChatRunningToolElapsed({
  scopeKey,
  itemKey
}: {
  scopeKey: string
  itemKey: string
}): React.JSX.Element {
  const t = useTranslate()
  const [initialAnchor] = useState(() => peekToolAnchor(scopeKey, itemKey) ?? Date.now())
  useEffect(() => {
    acquireToolAnchor(scopeKey, itemKey, initialAnchor)
    return () => {
      releaseToolAnchor(scopeKey, itemKey)
    }
  }, [scopeKey, itemKey, initialAnchor])
  const elapsed = useNowSnapshot(
    1_000,
    (now) => {
      const anchor = peekToolAnchor(scopeKey, itemKey) ?? initialAnchor
      return formatNativeChatDuration(Math.max(0, now - anchor) / 1000, t)
    },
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
  const visualOwner = useContext(NativeChatVisualOwnerContext)
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const duration = formatToolDuration(toolCallDurationMs(block), t)
  const exitCode = Number.isSafeInteger(block.exitCode) ? block.exitCode : undefined
  const startedAt =
    typeof block.startedAt === 'number' &&
    Number.isFinite(block.startedAt) &&
    block.startedAt > 0 &&
    block.startedAt <= MAX_DATE_MS
      ? block.startedAt
      : undefined
  const liveElapsed = block.state === 'running' && startedAt !== undefined
  const scopeKey = toolAnchorScopeKey(visualOwner, imageOwner)
  const callId = block.callId?.trim()
  const itemKey =
    startedAt === undefined
      ? null
      : callId
        ? `call:${callId}:${startedAt}`
        : `row:${messageId ?? 'unknown'}:${block.name}:${startedAt}`

  // Drop settled calls from the detached cache so finished tools never evict collapsed running ones.
  useEffect(() => {
    if (!liveElapsed && itemKey !== null) {
      clearToolAnchor(scopeKey, itemKey)
    }
  }, [liveElapsed, scopeKey, itemKey])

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
        liveElapsed && itemKey !== null ? (
          <NativeChatRunningToolElapsed
            key={`${scopeKey}:${itemKey}`}
            scopeKey={scopeKey}
            itemKey={itemKey}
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
