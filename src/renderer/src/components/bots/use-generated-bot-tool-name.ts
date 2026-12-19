import { useState } from 'react'
import { botToolNameFrom, freeBotToolName } from '../../../../shared/bot-tools'
import { isBotToolUrlPaste } from '../../../../shared/bot-tool-add'

/** The name Orca made up from a pasted URL, kept while the user hasn't chosen one so the server can replace it. */
export function useGeneratedBotToolName(
  draft: { name: string; url?: string },
  taken: ReadonlySet<string>
) {
  const [generated, setGenerated] = useState<string | null>(null)
  const isGenerated = generated !== null && draft.name === generated
  // A made-up name stays one the server can replace: its next free name comes from the URL's base.
  const free = freeBotToolName(
    isGenerated && draft.url ? botToolNameFrom(draft.url) : draft.name,
    taken
  )
  return {
    isGenerated,
    free,
    pasted: (source: string, name: string | undefined) =>
      setGenerated(name !== undefined && isBotToolUrlPaste(source) ? name : null),
    // Any typing in the name makes it the user's, even typed back to the made-up one.
    typed: (name: string) => {
      if (name !== draft.name) {
        setGenerated(null)
      }
    },
    tookFree: () => {
      if (isGenerated) {
        setGenerated(free)
      }
    }
  }
}
