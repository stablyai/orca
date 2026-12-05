import { useCallback, useState } from 'react'
import type { AiVaultPanelScope } from './ai-vault-scope-state'

/** A query belongs to the workspace or project it searched: moving to another clears it, picking a scope keeps it. */
export function useAiVaultPanelQuery(
  initialQuery: string,
  {
    preferredScope,
    activeWorktreeId,
    activeProjectKey
  }: {
    preferredScope: AiVaultPanelScope
    activeWorktreeId: string | null
    activeProjectKey: string | null
  }
) {
  const subject = {
    workspace: activeWorktreeId,
    project: activeProjectKey,
    all: null,
    bookmarks: null
  }[preferredScope]
  const [input, setInput] = useState({ text: initialQuery, submitted: initialQuery !== '' })
  const setQuery = useCallback((text: string) => setInput({ text, submitted: false }), [])
  const [typedFor, setTypedFor] = useState({ scope: preferredScope, subject })
  // Adjusted during render so the new workspace never paints, or searches, the old query.
  if (typedFor.scope !== preferredScope || typedFor.subject !== subject) {
    setTypedFor({ scope: preferredScope, subject })
    if (typedFor.scope === preferredScope) {
      setQuery('')
    }
  }
  return [input.text, setQuery, input.submitted] as const
}
