// Tells a bot's chat, once, which linked projects' skills it lacks because they are offline.
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { BoundedMap } from '#shared/collections/bounded-map'
import { translateMain } from '../../i18n/main-i18n'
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
    projects
      .filter((project) => project.drive === drive)
      .map((project) => project.name)
      .join(', ')
  const [inWsl, onDrive] = [named(false), named(true)]
  const text = [
    inWsl &&
      translateMain(
        'bots.offlineSkills.inWsl',
        'Skills not loaded from offline WSL projects: {{projects}}. To use them, copy their skill folders into {{bot}}’s own skills in its settings.',
        { projects: inWsl, bot }
      ),
    onDrive &&
      translateMain(
        'bots.offlineSkills.onDrive',
        'Skills not loaded from offline projects on a Windows drive: {{projects}}. Open them at their drive path from the sidebar, then start a new chat.',
        { projects: onDrive }
      )
  ]
    .filter(Boolean)
    .join('\n')
  return {
    // A relaunch with the same projects lands on the row the chat already has.
    id: `offline-skills:${projects
      .map((project) => project.id)
      .sort()
      .join(',')}`,
    body: {
      kind: 'status',
      text,
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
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
      return {
        text: '',
        ...plan,
        note: note.body,
        noteId: note.id,
        given: (receipt) => {
          plan?.given(receipt)
          if (unsaid.get(sessionId) === note) {
            unsaid.delete(sessionId)
          }
        }
      }
    }
  }
}
