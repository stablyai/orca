import type { installExternalConversations } from '../../external-conversations/external-conversations-install'
import { markThreadSeen } from '../../external-conversations/external-conversation-link-writes'
import { ownsHostReadMarks } from '../../bots/team-share/teammate-rules'
import { whenBotSubsystemsLoaded } from './bot-subsystems-slot'

type Install = typeof installExternalConversations
type InstalledExternalConversations = ReturnType<Install>

/** Installed at once when the bot subsystems are loaded; until then a profile has no link to read. */
export function deferredExternalConversations(
  ...args: Parameters<Install>
): InstalledExternalConversations {
  const [store, runtime] = args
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
    threadSeen: (sessionId, reader) => {
      if (installed) {
        installed.threadSeen(sessionId, reader)
        return
      }
      if (store && ownsHostReadMarks(reader) && markThreadSeen(store, sessionId)) {
        runtime.parts.bots.onConversationLinked?.()
      }
    }
  }
}
