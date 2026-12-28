// The skill folders a chat loads beside the agent's own: Orca's visuals skill, then each linked project's.

/** One skills folder, in the shapes the agents take it. */
import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '../../shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '../../shared/bots/settings/bot-work-choice-texts'

export type NativeChatSkillRoot = {
  /** Holds <skill>/SKILL.md; Codex and OpenCode take this. */
  skillsRoot: string
  /** A folder whose skills/ is skillsRoot; Grok and OMP plugin folders take this. */
  pluginDir: string
  /** Its skills are links, which Grok plugin folders skip. */
  linksOut?: true
}

export type LinkedProjectSkill = {
  name: string
  description: string
  /** The SKILL.md with links resolved, so an agent that reads it from the index finds it. */
  skillFile: string
  /** Model invocation is off; the fallback index lists it by name only, after auto skills. */
  manualOnly?: true
}

/** A project a bot links for skills, as a chat about to start loads it. */
export type LinkedSkillProject = {
  name: string
  repoPath: string
  skills: readonly LinkedProjectSkill[]
}

/** A bot chat's linked skills: the bot's one folder of links to every linked project's admitted
 *  skills (skills/ for plugin-folder agents and Codex, .claude/skills for Claude as an added
 *  directory), which Orca keeps current so a running Claude or Codex picks changes up; null for a
 *  chat that isn't a bot's. */
export type LinkedSkills = {
  root: (NativeChatSkillRoot & { linksOut: true }) | null
  projects: readonly LinkedSkillProject[]
  /** The session is a worker in the bot's home, which does the work itself. */
  forWorker?: boolean
  /** Who does the bot's code work; absent is a worker. */
  codeWork?: BotWorkChoices['codeWork']
}

export const NO_LINKED_SKILLS: LinkedSkills = { root: null, projects: [] }

/** A linked project's skills as a list names them. */
export type LinkedSkillListing = Pick<LinkedSkillProject, 'name' | 'skills'>

// Codex budgets its skill list at 2% of context; the whole index stays well under that.
const INDEX_MAX_CHARS = 12_000

function skillIndex(projects: readonly LinkedSkillListing[]): string[] {
  const lines: string[] = []
  let size = 0
  const fits = (line: string): boolean => size + line.length + 1 <= INDEX_MAX_CHARS
  const push = (line: string): void => {
    lines.push(line)
    size += line.length + 1
  }
  const listBlock = (
    intro: string,
    manualOnly: boolean,
    entry: (skill: LinkedProjectSkill) => string
  ): void => {
    const listed = projects
      .map((project) => ({
        name: project.name,
        skills: project.skills.filter((skill) => (skill.manualOnly === true) === manualOnly)
      }))
      .filter((project) => project.skills.length > 0)
    if (listed.length === 0) {
      return
    }
    if (!fits(intro)) {
      const count = listed.reduce((total, project) => total + project.skills.length, 0)
      push(`- ${count} more, only for when the user names one, not listed`)
      return
    }
    push(intro)
    for (const [projectIndex, project] of listed.entries()) {
      const header = `- ${project.name}:`
      if (!fits(header)) {
        push(`- ${listed.length - projectIndex} more projects not listed`)
        return
      }
      push(header)
      for (const [index, skill] of project.skills.entries()) {
        const line = entry(skill)
        if (!fits(line)) {
          push(`  - ${project.skills.length - index} more not listed`)
          break
        }
        push(line)
      }
    }
  }
  // Auto skills first so manual-only ones, listed without descriptions, never crowd them out.
  listBlock(
    'These are not loaded as your skills. When one fits, read its SKILL.md first:',
    false,
    (skill) => `  - ${skill.name}: ${skill.description} → ${skill.skillFile}`
  )
  listBlock(
    'Use these only when the user names one; read its SKILL.md first:',
    true,
    (skill) => `  - ${skill.name} → ${skill.skillFile}`
  )
  return lines
}

/** How the bot, or a worker in its home, uses linked skills, with an index of those its agent didn't
 *  load (or, `named`, the names of those it did, which a running agent's own list may not show yet);
 *  null without any. */
export function linkedSkillsSection(
  {
    projects,
    forWorker,
    codeWork = BOT_WORK_CHOICE_DEFAULTS.codeWork
  }: Pick<LinkedSkills, 'forWorker' | 'codeWork'> & { projects: readonly LinkedSkillListing[] },
  unloaded: readonly LinkedSkillListing[],
  named = false
): string | null {
  if (projects.length === 0) {
    return null
  }
  const names = projects.map((project) => project.name).join(', ')
  const index = skillIndex(unloaded)
  const usage = forWorker
    ? 'use them when they fit your task.'
    : botWorkChoiceTexts({ ...BOT_WORK_CHOICE_DEFAULTS, codeWork }).codeWork.linkedSkills
  return [
    '## Skills from linked projects',
    '',
    `Skills from ${names}: ${usage}`,
    ...(named
      ? [
          '',
          ...projects
            .filter((project) => !unloaded.includes(project))
            .map(
              (project) =>
                `- ${project.name}: ${project.skills.map((skill) => skill.name).join(', ')}`
            )
        ]
      : []),
    ...(index.length > 0 ? ['', ...index] : [])
  ].join('\n')
}
