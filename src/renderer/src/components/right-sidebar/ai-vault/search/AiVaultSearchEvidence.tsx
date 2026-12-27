import type React from 'react'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import { useTranslate } from '@/i18n/use-translate'
import { conversationRoleLabel } from '../session-list/ai-vault-session-row-display'

const LEADING_CONTEXT_CHARS = 12

function searchSnippetLeadingContext(text: string): string {
  const points = Array.from(text)
  if (points.length <= LEADING_CONTEXT_CHARS) {
    return text
  }
  // Include the preceding character so trimming preserves complete words at the boundary.
  const context = points
    .slice(-LEADING_CONTEXT_CHARS - 1)
    .join('')
    .replace(/^\S*\s*/u, '')
  return `…${context}`
}

export function highlightedSearchSnippet(snippet: string): React.ReactNode[] {
  const parts: React.ReactNode[] = []
  const marker = /\[\[([\s\S]*?)\]\]/g
  let offset = 0

  for (const match of snippet.matchAll(marker)) {
    const index = match.index
    if (index > offset) {
      const context = snippet.slice(offset, index)
      parts.push(offset === 0 ? searchSnippetLeadingContext(context) : context)
    }
    parts.push(
      <mark
        key={`${index}:${match[1]}`}
        className="rounded-sm bg-sidebar-accent px-0.5 font-medium text-sidebar-accent-foreground"
      >
        {match[1]}
      </mark>
    )
    offset = index + match[0].length
  }

  if (offset < snippet.length) {
    parts.push(snippet.slice(offset))
  }
  return parts
}

export function AiVaultSearchEvidence({
  hit,
  session
}: {
  hit: AiVaultSearchHit
  session: AiVaultSession
}): React.JSX.Element {
  const t = useTranslate()
  const evidence = hit.evidence
  let availability: string | null = null
  if (hit.source.presence === 'unverifiable') {
    availability = t(
      'auto.components.right.sidebar.AiVaultSearchEvidence.sourceUnverifiable',
      'Transcript availability could not be verified'
    )
  } else if (hit.source.presence === 'missing') {
    availability = t(
      'auto.components.right.sidebar.AiVaultSearchEvidence.sourceMissing',
      'Transcript is no longer available'
    )
  }

  return (
    <div className="mt-0.5 min-w-0 text-xs leading-4 text-muted-foreground">
      {evidence ? (
        <div dir="auto" className="line-clamp-2 text-start [overflow-wrap:anywhere]">
          {evidence.role !== 'assistant' ? (
            <bdi>{conversationRoleLabel(evidence.role, t, session)}: </bdi>
          ) : null}
          {highlightedSearchSnippet(evidence.snippet)}
        </div>
      ) : (
        <div className="line-clamp-1">
          {t(
            'auto.components.right.sidebar.AiVaultSearchEvidence.metadataMatch',
            'Match in session metadata'
          )}
        </div>
      )}
      {availability ? <div className="line-clamp-1 text-2xs">{availability}</div> : null}
    </div>
  )
}
