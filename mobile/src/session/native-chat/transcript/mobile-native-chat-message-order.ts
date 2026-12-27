import { createContext } from 'react'

import type { A2uiTranscriptRank } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-order'

/**
 * The row message's canonical transcript rank — journal position, timestamp fallback. The
 * a2ui queues replay in it: virtualization and stream completion mount rows out of sequence,
 * and history loading prepends, so a row index would describe one revision of the list.
 */
export const MobileNativeChatMessageOrderContext = createContext<A2uiTranscriptRank | undefined>(
  undefined
)
