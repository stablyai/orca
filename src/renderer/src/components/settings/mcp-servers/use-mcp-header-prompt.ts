import { useEffect, useRef, useState } from 'react'
import type { BotToolDraft } from '#shared/bots/tools/bot-tool-draft'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'

/** Each increase of `promptHeaderCount` focuses the first empty header input, adding a header when there is none. */
export function useMcpHeaderPrompt({
  promptHeaderCount,
  draft,
  setDraft,
  readOnly
}: {
  promptHeaderCount: number
  draft: BotToolDraft | null
  setDraft: (draft: BotToolDraft) => void
  readOnly: boolean
}): { headersRef: React.RefObject<HTMLDivElement | null>; seededHeaderId: string | null } {
  const headersRef = useRef<HTMLDivElement>(null)
  const handledPromptRef = useRef(0)
  const [seededHeaderId, setSeededHeaderId] = useState<string | null>(null)
  const command = draft?.mode === 'command'

  useEffect(() => {
    if (
      !promptHeaderCount ||
      promptHeaderCount === handledPromptRef.current ||
      !draft ||
      command ||
      readOnly
    ) {
      return
    }
    if (draft.headers.length === 0) {
      // Seed a blank header and handle the prompt on the next run, once its input exists.
      const rowId = createBrowserUuid()
      setSeededHeaderId(rowId)
      setDraft({ ...draft, headers: [{ id: rowId, key: '', value: '' }] })
      return
    }
    handledPromptRef.current = promptHeaderCount
    const raf = requestAnimationFrame(() => {
      headersRef.current?.scrollIntoView({ block: 'nearest' })
      const inputs = headersRef.current?.querySelectorAll<HTMLInputElement>('input')
      const target = inputs ? Array.from(inputs).find((input) => !input.value) : undefined
      ;(target ?? inputs?.[0])?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [command, draft, promptHeaderCount, readOnly, setDraft])

  return { headersRef, seededHeaderId }
}
