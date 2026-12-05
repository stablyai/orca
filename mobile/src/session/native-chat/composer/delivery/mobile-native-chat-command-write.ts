import type { CatalogCommandDelivery } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { NativeChatHeldPickDeferredError } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-dispatch'
import {
  acquireMobileNativeChatTerminalWrite,
  waitForMobileNativeChatTerminalWrite
} from './mobile-native-chat-terminal-write-lock'

export { releaseMobileNativeChatTerminalWrite } from './mobile-native-chat-terminal-write-lock'

export type MobileNativeChatCommandOptions = {
  delivery?: CatalogCommandDelivery
  /** A pick held through the turn: it waits for a queued send instead of failing on its write. */
  afterQueuedSends?: boolean
}

// Long enough for a queued send's body and Enter; a write still holding the terminal after it is stuck.
const HELD_PICK_WRITE_WAIT_MS = 30_000

/** Takes the terminal for an option command. A held pick waits out other commands; once input such
 *  as a queued message went first, that started a turn, so the pick waits for the turn instead. */
export async function acquireMobileNativeChatCommandWrite(
  terminal: string,
  options: MobileNativeChatCommandOptions | undefined
): Promise<boolean> {
  while (!acquireMobileNativeChatTerminalWrite(terminal, 'command')) {
    if (!options?.afterQueuedSends) {
      return false
    }
    const holder = await waitForMobileNativeChatTerminalWrite(terminal, HELD_PICK_WRITE_WAIT_MS)
    if (holder === 'timeout') {
      return false
    }
    if (holder === 'input') {
      throw new NativeChatHeldPickDeferredError()
    }
  }
  return true
}
