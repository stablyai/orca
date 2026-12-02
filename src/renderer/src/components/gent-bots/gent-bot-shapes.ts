// open-bot-avatar shapes as bot pictures: their definitions, and a still of each per colour.
import {
  BASE_PITCH,
  BASE_YAW,
  examples,
  renderAvatarSvg,
  type AvatarDefinition,
  type AvatarState
} from 'open-bot-avatar'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  BotAvatarColorSchema,
  DEFAULT_BOT_AVATAR_COLOR
} from '../../../../shared/bots/bot-avatar-color'
import { GALLERY_SHAPES, SHAPE_COLORS } from './gent-bot-shape-gallery'

/** Every shape a bot can wear in Gent, in picker order: the gallery, then the package's starters. */
export const BOT_SHAPE_IDS = [
  'cat',
  'bunny',
  'bull',
  'ghost',
  'brain',
  'cloud',
  'egg',
  'star',
  'rocket',
  'shield',
  'book',
  'camera',
  'magnifier',
  'paint-brush',
  'palette',
  'witch-hat',
  'mug',
  'lightbulb',
  'chat',
  'sprout',
  'watering-can',
  'controller',
  'barbell'
] as const

export type BotShapeId = (typeof BOT_SHAPE_IDS)[number]

const DEFINITIONS = new Map([...GALLERY_SHAPES, ...examples].map((shape) => [shape.id, shape]))

/** Picker order; a shape a package upgrade drops is left out rather than drawn wrong. */
export const GENT_SHAPE_IDS = BOT_SHAPE_IDS.filter((id) => DEFINITIONS.has(id))

export function botShapeDefinition(id: BotShapeId): AvatarDefinition | null {
  return DEFINITIONS.get(id) ?? null
}

export function botShapeName(id: BotShapeId): string {
  return DEFINITIONS.get(id)?.name ?? id
}

/** open-bot-avatar's editor swatches: bright enough for a shape, where Orca's mascot tints are pale. */
export const GENT_SHAPE_COLORS = [
  '#ff6a1a',
  '#f8a01c',
  '#f2384b',
  '#ec4899',
  '#8b5cf6',
  '#1f7cf2',
  '#14b3a5',
  '#1fbf68',
  '#a8693f',
  '#7a7a7a',
  '#f4f4f4'
] as const

/** The shape's own colour, which it gets when the bot's colour is not one of the swatches. */
export function botShapeOwnColor(id: BotShapeId): string {
  return SHAPE_COLORS[id] ?? GENT_SHAPE_COLORS[0]
}

export function botShapeColor(color: string | null | undefined): string {
  const parsed = BotAvatarColorSchema.safeParse(color)
  return parsed.success ? parsed.data : DEFAULT_BOT_AVATAR_COLOR
}

// At rest a face turns toward the text on its right, as Grok Bot's do: the package rests turned left (BASE_YAW),
// and a live look target turns the body 0.32 per unit of x (its LOOK_YAW), so this x mirrors that rest.
export const GENT_FACING = { x: -BASE_YAW / 0.32, y: 0 }
// A still keeps the body put (it draws with reduced motion), so it takes the same turn as a view, and the eyes
// the share of the look they get live (0.7, the package's LOOK_EYES).
export const GENT_STILL_FACING = {
  view: { yaw: -2 * BASE_YAW, pitch: -BASE_PITCH / 2 },
  gaze: { x: GENT_FACING.x * 0.7, y: 0 }
}

// Building a shape's volume takes a few ms, so each still is drawn once per colour.
const stills = new Map<string, string>()

/** The shape at rest as an SVG data URL, for every place that shows a picture without its state. */
export function botShapeStill(id: BotShapeId, color: string | null | undefined): string | null {
  const definition = botShapeDefinition(id)
  if (!definition) {
    return null
  }
  const fill = botShapeColor(color)
  const key = `${id}|${fill}`
  let still = stills.get(key)
  if (!still) {
    const svg = renderAvatarSvg(definition, {
      color: fill,
      state: 'idle',
      reducedMotion: true,
      ...GENT_STILL_FACING
    })
    still = `data:image/svg+xml,${encodeURIComponent(svg)}`
    stills.set(key, still)
  }
  return still
}

/** What a shape acts out for a bot's status: done only until its reply is read. */
export function gentShapeState(
  status: WorktreeStatus,
  { toolRunning, unread }: { toolRunning: boolean; unread: boolean }
): AvatarState {
  switch (status) {
    case 'working':
    case 'monitoring':
      return toolRunning ? 'working' : 'thinking'
    case 'permission':
    case 'unconfirmed':
      return 'waiting'
    case 'failed':
    case 'interrupted':
      return 'blocked'
    case 'done':
      return unread ? 'done' : 'idle'
    case 'active':
    case 'inactive':
      return 'idle'
  }
}
