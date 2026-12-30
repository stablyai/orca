// Tells a bot's chat, once, which linked projects' skills it lacks because they are offline.
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  BOT_OFFLINE_SKILLS_FRAME_KIND,
  botOfflineSkillsText,
  type BotOfflineSkillsNotice
} from '#shared/native-chat/transcript/notices/bot-offline-skills-notice'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionTurnContextPlan } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'

/** `drive`: a Windows drive seen through WSL, which Orca can open at its drive path. */
export type OfflineSkillProject = { id: string; name: string; drive: boolean }

type OfflineSkillsNote = { id: string; body: AgentJournalPlainStatusItem }

export function offlineSkillsNote(
  bot: string,
  projects: readonly OfflineSkillProject[]
): OfflineSkillsNote | null {
  if (projects.length === 0) {
    return null
  }
  const named = (drive: boolean) =>
    projects.filter((project) => project.drive === drive).map((project) => project.name)
  const notice: BotOfflineSkillsNotice = { bot, inWsl: named(false), onDrive: named(true) }
  return {
    // A relaunch with the same projects lands on the row the chat already has.
    id: `offline-skills:${projects
      .map((project) => project.id)
      .sort()
      .join(',')}`,
    body: {
      kind: 'status',
      text: botOfflineSkillsText(notice),
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
      providerFrame: {
        provider: 'orca',
        kind: BOT_OFFLINE_SKILLS_FRAME_KIND,
        payload: boundPayload(JSON.stringify(notice), PROVIDER_FRAME_PAYLOAD_LIMITS)
      }
    }
  }
}

type Planned = Promise<StructuredAgentSessionTurnContextPlan | null>

/** Holds what each launch skipped until a turn the agent took carries it into the chat. */
export function createOfflineSkillsNotes() {
  const unsaid = new BoundedMap<string, OfflineSkillsNote>({ maxEntries: 2_000 })
  return {
    launched: (sessionId: string, bot: string, projects: readonly OfflineSkillProject[]): void => {
      const note = offlineSkillsNote(bot, projects)
      if (note) {
        unsaid.set(sessionId, note)
      } else {
        unsaid.delete(sessionId)
      }
    },
    withNote: async (sessionId: string, planned: Planned): Planned => {
      const plan = await planned
      const note = unsaid.get(sessionId)
      // A turn has one row of its own; this waits for one that is free.
      if (!note || plan?.note) {
        return plan
      }
      const attach = (
        current: StructuredAgentSessionTurnContextPlan | null
      ): StructuredAgentSessionTurnContextPlan => ({
        text: '',
        ...current,
        note: note.body,
        noteId: note.id,
        given: (receipt) => {
          current?.given(receipt)
          if (unsaid.get(sessionId) === note) {
            unsaid.delete(sessionId)
          }
        }
      })
      const atDispatch = plan?.atDispatch
      return atDispatch ? { ...attach(plan), atDispatch: () => attach(atDispatch()) } : attach(plan)
    }
  }
}
