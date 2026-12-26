// What the owner ticked or cleared, item by item: a pick lists its whole part as the dialog showed it,
// so putting that list over what a link was last published with would undo older exclusions.
import type { BotShareCandidateSummary } from '../../../../../shared/bots/sharing/bot-package'
import { pickedOf } from '../../../../../shared/bots/sharing/bot-share-pick-lists'
import { toggledOutside } from '../../../../../shared/bots/sharing/bot-share-skill-picks'
import { BOT_SHARE_MAX_PICKS } from '../../../../../shared/rpc-contract/bots-share-params'
import { pickedSkills } from './bot-share-pages'
import type { BotShareSelection } from './bot-share-rpc'

type Available = BotShareCandidateSummary['available']

/** On or off, by item. */
export type BotShareTicks = ReadonlyMap<string, boolean>

const PARTS = ['skills', 'tools', 'schedules', 'eventSuggestions', 'memory'] as const
type Part = (typeof PARTS)[number]
type Item = { id: string; name: string; on: boolean }

/** A skill linked in from another folder since its tick is a new choice, so the folder is in its id. */
function skillId(skill: Available['skills'][number]): string {
  return JSON.stringify(['skills', skill.name, skill.optInKey])
}

function itemsOf(selection: BotShareSelection, available: Available): Record<Part, Item[]> {
  const listed = (
    part: Exclude<Part, 'skills'>,
    all: string[],
    picks = selection[part]
  ): Item[] => {
    const picked = new Set(pickedOf(picks, all))
    return [...new Set(all)].map((name) => ({
      id: JSON.stringify([part, name]),
      name,
      on: picked.has(name)
    }))
  }
  const skills = new Set(pickedSkills(selection, available.skills))
  return {
    skills: available.skills.map((skill) => ({
      id: skillId(skill),
      name: skill.name,
      on: skills.has(skill.name)
    })),
    tools: listed(
      'tools',
      available.tools.map((tool) => tool.name)
    ),
    schedules: listed(
      'schedules',
      available.schedules.map((schedule) => schedule.automationId)
    ),
    eventSuggestions: listed(
      'eventSuggestions',
      available.eventSuggestions.map((event) => event.automationId)
    ),
    memory: listed(
      'memory',
      available.memory.map((note) => note.topic),
      selection.memory ?? []
    )
  }
}

/** The ticks with every item that `after` switched on or off since `before`. */
export function recordTicks(
  ticks: BotShareTicks,
  before: BotShareSelection,
  after: BotShareSelection,
  available: Available
): BotShareTicks {
  const was = itemsOf(before, available)
  const is = itemsOf(after, available)
  const next = new Map(ticks)
  for (const part of PARTS) {
    is[part].forEach((item, index) => {
      if (item.on !== was[part][index].on) {
        next.set(item.id, item.on)
      }
    })
  }
  return next
}

/** The published picks with the owner's ticks on them; a part without ticks stays as published. */
export function applyTicks(
  published: BotShareSelection,
  ticks: BotShareTicks,
  available: Available
): BotShareSelection {
  const items = itemsOf(published, available)
  const next = { ...published }
  for (const part of PARTS) {
    if (items[part].some((item) => ticks.has(item.id))) {
      next[part] = items[part]
        .filter((item) => ticks.get(item.id) ?? item.on)
        .map((item) => item.name)
    }
  }
  // Published and new files together can pass the limit; none left reads as memory switched off.
  next.memory = next.memory?.length ? next.memory.slice(0, BOT_SHARE_MAX_PICKS) : undefined
  for (const skill of available.skills) {
    const on = ticks.get(skillId(skill))
    if (on !== undefined && skill.optInKey !== undefined) {
      next.outsideSkills = toggledOutside(
        next.outsideSkills ?? [],
        { name: skill.name, optInKey: skill.optInKey },
        on
      )
    }
  }
  return next
}
