import { useMemo } from 'react'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatContextUsageReading } from './native-chat-context-usage-presentation'
import { summarizeContextUsage } from '../../../../../shared/native-chat/native-chat-context-usage-summary'

/** The ring's input. A terminal-backed chat has no structured journal, so it shows no ring. */
export function useNativeChatContextUsageSummary(
  structuredTransport: NativeChatStructuredComposerTransport | undefined
): NativeChatContextUsageReading | null {
  const usage = structuredTransport?.contextUsage ?? null
  return useMemo(
    () => (usage && usage !== 'pending' ? summarizeContextUsage(usage) : usage),
    [usage]
  )
}
