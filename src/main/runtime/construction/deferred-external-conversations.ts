import type { installExternalConversations } from '../../external-conversations/external-conversations-install'
import { whenBotSubsystemsLoaded } from './bot-subsystems-slot'

type Install = typeof installExternalConversations
type InstalledExternalConversations = ReturnType<Install>

/** Installed at once when the bot subsystems are loaded; until then a profile has no link to read. */
export function deferredExternalConversations(
  ...args: Parameters<Install>
): InstalledExternalConversations {
  let installed: InstalledExternalConversations | null = null
  // A caller asked for the seam before it loaded: it is built on load, as that call would have.
  let wanted = false
  whenBotSubsystemsLoaded(({ installExternalConversations }) => {
    installed = installExternalConversations(...args)
    if (wanted) {
      installed.current()
    }
  })
  return {
    current: () => {
      wanted ||= installed === null
      return installed?.current() ?? null
    },
    slackMirror: () => {
      wanted ||= installed === null
      return installed?.slackMirror() ?? null
    },
    threadSeen: (sessionId, reader) => installed?.threadSeen(sessionId, reader)
  }
}
