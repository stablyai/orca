// The linked-project skills a running bot chat should have, against the list its agent was given.

import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import { botTurnFingerprint as fingerprint } from '../soul-memory/bot-turn-memory-update'

const COPY = {
  skills:
    '[The skills from your linked projects, as they are now; this replaces any earlier list.]',
  noSkills:
    '[You have no skills from linked projects now; any earlier list of them no longer applies.]'
}

/** A bot's linked projects now (null: none ever), those its session's launch scanned, and the
 *  section a session's agent should have for the given projects. */
export type BotTurnLinkedSkills = {
  projects: (botId: string) => readonly string[] | null
  launchScanned: (sessionId: string) => readonly string[] | null
  disabledSkills?: (botId: string) => ReadonlySet<string> | undefined
  launchDisabledSkills?: (sessionId: string) => ReadonlySet<string> | undefined
  /** Who does the bot's code work now, and when the session launched. */
  codeWork?: (botId: string) => BotWorkChoices['codeWork'] | undefined
  launchCodeWork?: (sessionId: string) => BotWorkChoices['codeWork'] | undefined
  listed: (
    botId: string,
    projects: readonly string[],
    sessionId: string,
    forWorker: boolean
  ) => Promise<string | null>
}

export const NO_BOT_TURN_LINKED_SKILLS: BotTurnLinkedSkills = {
  projects: () => null,
  launchScanned: () => null,
  listed: async () => null
}

export type BotTurnSkills = {
  botId: string
  /** The linked-skills section this launch has, and the one the agent was given (fingerprint;
   *  null: unknown, so the next turn sends it). */
  skillsNow: string | null
  skills: string | null
  /** `skills` as the launch's own prompt gave it, which a compaction keeps. */
  launchedSkills: string | null
  /** The linked projects `skillsNow` reflects; null: unknown. */
  skillProjects: string | null
}

export const linkedProjectsKey = (
  ids: readonly string[] | null,
  disabledSkills?: ReadonlySet<string>,
  /** The section says who does the code work, so a change of that counts as one too. */
  codeWork: BotWorkChoices['codeWork'] = BOT_WORK_CHOICE_DEFAULTS.codeWork
): string | null => {
  if (!ids) {
    return null
  }
  if (codeWork !== BOT_WORK_CHOICE_DEFAULTS.codeWork) {
    return `${codeWork}:${linkedProjectsKey(ids, disabledSkills)}`
  }
  const sortedIds = [...ids].sort()
  const sortedDisabled = disabledSkills && disabledSkills.size > 0 ? [...disabledSkills].sort() : []
  return sortedDisabled.length > 0
    ? JSON.stringify({ ids: sortedIds, disabled: sortedDisabled })
    : JSON.stringify(sortedIds)
}

export function launchedLinkedSkills(section: string | null, delivered: boolean) {
  const skills = delivered ? fingerprint(section) : null
  return { skillsNow: section, skills, launchedSkills: skills }
}

/** A compaction keeps only what the launch's own prompt gave. */
export const skillsAfterCompaction = (entry: BotTurnSkills): string | null =>
  entry.skills === entry.launchedSkills ? entry.skills : null

/** The linked-skills replacement the agent still needs: what it was given against what it should
 *  have now. An empty list is a replacement too, so an unlinked project's skills stop applying. */
export function linkedSkillsUpdate(entry: BotTurnSkills): { text: string; skills: string } | null {
  const skills = fingerprint(entry.skillsNow)
  if (skills === entry.skills) {
    return null
  }
  return {
    text: entry.skillsNow ? `${COPY.skills}\n\n${entry.skillsNow}` : COPY.noSkills,
    skills
  }
}

/** The list for projects linked or unlinked since `entry` was set; null when none changed or a
 *  listing failed, which keeps the last good list and tries again next turn. */
export async function relinkedSkills(
  linkedSkills: BotTurnLinkedSkills,
  sessionId: string,
  entry: BotTurnSkills,
  forWorker = false
): Promise<Pick<BotTurnSkills, 'skillProjects' | 'skillsNow'> | null> {
  const ids = linkedSkills.projects(entry.botId)
  const skillProjects = linkedProjectsKey(
    ids,
    linkedSkills.disabledSkills?.(entry.botId),
    forWorker ? undefined : linkedSkills.codeWork?.(entry.botId)
  )
  if (skillProjects === entry.skillProjects) {
    return null
  }
  const skillsNow = await linkedSkills
    .listed(entry.botId, ids ?? [], sessionId, forWorker)
    .catch(() => undefined)
  return skillsNow === undefined ? null : { skillProjects, skillsNow }
}
