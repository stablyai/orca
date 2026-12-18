import type { TspTone } from '../../../../../shared/tsp/tsp-prop-readers'

/** Foreground for a node's semantic tone; neutral inherits. */
export const TSP_TONE_TEXT_CLASS: Readonly<Record<TspTone, string>> = {
  neutral: '',
  accent: 'text-chat-foreground-strong',
  info: 'text-chat-foreground-strong',
  success: 'text-status-success',
  warning: 'text-status-warning-text',
  error: 'text-destructive',
  pending: 'text-agent-working-text',
  muted: 'text-chat-foreground-faint',
  user: 'text-chat-sender'
}

/** Status dots and chips share the tone palette. */
export const TSP_TONE_DOT_CLASS: Readonly<Record<TspTone, string>> = {
  neutral: 'bg-chat-foreground-faint',
  accent: 'bg-chat-foreground-strong',
  info: 'bg-chat-foreground-strong',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  error: 'bg-destructive',
  pending: 'bg-agent-working',
  muted: 'bg-chat-foreground-faint',
  user: 'bg-chat-sender'
}

// Span tokens from the TSP vocabulary; unknown tokens (program theme names) draw plain.
const SPAN_TOKEN_CLASS: Readonly<Record<string, string>> = {
  muted: 'text-chat-foreground-faint',
  dim: 'text-chat-foreground-faint',
  strong: 'font-semibold text-chat-foreground-strong',
  em: 'italic',
  accent: 'text-chat-foreground-strong',
  success: 'text-status-success',
  warning: 'text-status-warning-text',
  error: 'text-destructive',
  info: 'text-chat-foreground-strong',
  code: 'rounded-sm bg-chat-inline-code-surface px-1 font-mono text-[0.92em]',
  mono: 'font-mono',
  path: 'font-mono',
  key: 'font-mono font-medium',
  link: 'underline underline-offset-2',
  num: 'tabular-nums',
  ins: 'text-chat-diff-added',
  del: 'text-chat-diff-removed line-through',
  // Matched query text: emphasis without a fill, like the command palette's matches.
  mark: 'font-semibold text-foreground',
  typo: 'underline decoration-destructive decoration-wavy',
  icon: 'font-mono',
  hide: 'hidden'
}

export function tspSpanTokenClasses(tokens: string | undefined): string {
  if (!tokens) {
    return ''
  }
  return tokens
    .split(' ')
    .map((token) => SPAN_TOKEN_CLASS[token] ?? '')
    .filter((name) => name.length > 0)
    .join(' ')
}
