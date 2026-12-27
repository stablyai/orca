// The bot's own skills as a tidy-up's prompt shows them, so it adds no copy of what one already says.
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotOwnSkillText } from '../skills/bot-own-skills'

/** As much as the chats get, before the marks: about six skills of a usual length, whole. */
const MAX_CHARS = 40_000
const CUT = '\n(The rest of this skill is not shown.)'

/** Whole when all fit; else each gets an even share, and those past the smallest share are counted. */
export function ownSkillsText(skills: readonly BotOwnSkillText[]): string {
  const texts = skills.map((skill) => `Skill ${skill.name}: ${skill.description}\n${skill.body}`)
  if (texts.join('\n\n').length > MAX_CHARS) {
    const share = Math.max(400, Math.floor(MAX_CHARS / texts.length))
    const left = texts.splice(Math.floor(MAX_CHARS / share)).length
    texts.forEach((text, at) => {
      texts[at] = text.length > share ? sliceAtCodeUnitLimit(text, share - CUT.length) + CUT : text
    })
    texts.push(...(left > 0 ? [`(${left} more skills are not shown.)`] : []))
  }
  // A mark on every line, so text posing as Orca's label or a chat still reads as the skill's.
  const lines = texts.join('\n\n').replace(/\r\n?/g, '\n')
  return lines && lines.replace(/^/gm, '| ')
}
