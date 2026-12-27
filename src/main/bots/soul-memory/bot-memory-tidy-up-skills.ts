// The bot's own skills as a tidy-up's prompt shows them, so it adds no copy of what one already says.
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

export type BotOwnSkillText = { name: string; description: string; body: string }

/** As much as the chats get: about six skills of a usual length, whole. */
const TIDY_UP_SKILLS_CHARS = 40_000
const CUT = '\n(The rest of this skill is not shown.)\n\n'

/** Shortest first, each with an even share of the room left: a long one gets what others don't need. */
export function ownSkillsText(skills: readonly BotOwnSkillText[]): string {
  let left = TIDY_UP_SKILLS_CHARS
  return skills
    .toSorted((a, b) => a.body.length - b.body.length)
    .map(({ name, description, body }, index) => {
      const room = Math.floor(left / (skills.length - index))
      const about = sliceAtCodeUnitLimit(description, Math.floor(room / 2))
      // A mark on every line, so text posing as Orca's label or a chat still reads as the skill's.
      const text = `## ${sliceAtCodeUnitLimit(name, 100)}\n${about}\n${body.replace(/^/gm, '| ')}\n\n`
      const cut = CUT.length < room ? CUT : '\n\n'
      const shown =
        text.length <= room ? text : `${sliceAtCodeUnitLimit(text, room - cut.length)}${cut}`
      left -= shown.length
      return shown
    })
    .join('')
    .trimEnd()
}
