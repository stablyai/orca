// The bot's own skills as a tidy-up's prompt shows them, so it adds no copy of what one already says.
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotOwnSkillText } from '../skills/bot-own-skills'

/** As much as the chats get, before the marks: about six skills of a usual length, whole. */
const MAX_CHARS = 40_000
const MIN_SHARE = 400
const CUT = '\n(The rest of this skill is not shown.)'

/** Whole when all fit; else shortest first, each with an even share of the room left, and those past
 *  the smallest share are counted. */
export function ownSkillsText(skills: readonly BotOwnSkillText[]): string {
  const texts = skills.map((skill) => `Skill ${skill.name}: ${skill.description}\n${skill.body}`)
  if (texts.join('\n\n').length > MAX_CHARS) {
    const left = texts.sort((a, b) => a.length - b.length).splice(MAX_CHARS / MIN_SHARE).length
    let room = MAX_CHARS
    texts.forEach((text, at) => {
      const share = Math.floor(room / (texts.length - at))
      texts[at] = text.length > share ? sliceAtCodeUnitLimit(text, share - CUT.length) + CUT : text
      room -= texts[at].length
    })
    texts.push(...(left > 0 ? [`(${left} more skills are not shown.)`] : []))
  }
  // A mark on every line, so text posing as Orca's label or a chat still reads as the skill's.
  const lines = texts.join('\n\n').replace(/\r\n?/g, '\n')
  return lines && lines.replace(/^/gm, '| ')
}
