// A bot's face on the Gent screen: a shape picture acts out the bot's state live; any other picture is drawn as Orca draws it.
import { useEffect, useRef, useState } from 'react'
import type { AvatarState } from 'open-bot-avatar'
import { mountAvatar, type MountedAvatar } from 'open-bot-avatar/dom'
import { cn } from '@/lib/class-names'
import type { BotOnHost } from '@/lib/bot-hosts'
import { BotAvatar } from '@/components/bots/BotAvatar'
import type { BotPictureSize } from '@/components/bots/bot-mascot-look'
import type { Bot } from '../../../../shared/bot-types'
import {
  GENT_FACING,
  GENT_STILL_FACING,
  botShapeColor,
  botShapeDefinition,
  type BotShapeId
} from './gent-bot-shapes'
import { useGentBotShape } from './gent-bot-faces'

const CALM_STATES: ReadonlySet<AvatarState> = new Set(['idle', 'waiting', 'done'])

export function GentBotFace({
  bot,
  state,
  size,
  followPointer,
  hoverRow,
  className
}: {
  bot: Pick<Bot, 'id' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & BotOnHost
  state: AvatarState
  size?: BotPictureSize
  followPointer?: boolean
  hoverRow?: string
  className?: string
}): React.JSX.Element {
  const face = useGentBotShape(bot)
  return face ? (
    <GentLiveShape
      shape={face.shape}
      color={face.color}
      state={state}
      followPointer={followPointer}
      hoverRow={hoverRow}
      className={className}
    />
  ) : (
    <BotAvatar bot={bot} size={size} className={className} />
  )
}

export function GentLiveShape({
  shape,
  color,
  state,
  followPointer = false,
  hoverRow,
  live = false,
  className
}: {
  shape: BotShapeId
  color: string | null | undefined
  state: AvatarState
  followPointer?: boolean
  /** Turn to the pointer while the closest ancestor matching this selector is hovered, as Grok Bot's list does. */
  hoverRow?: string
  /** Keep animating at rest too (the picker's preview). */
  live?: boolean
  className?: string
}): React.JSX.Element {
  const host = useRef<HTMLSpanElement>(null)
  const avatar = useRef<MountedAvatar | null>(null)
  const definition = botShapeDefinition(shape)
  const fill = botShapeColor(color)
  const hovered = useRowHovered(host, hoverRow)
  const following = followPointer || hovered
  // A calm pose plays its entrance, then holds as a still frame, so resting bots cost no frames.
  const restKey = !live && !following && CALM_STATES.has(state) ? state : null
  const [rest, setRest] = useState({ key: restKey, settled: restKey !== null })
  if (rest.key !== restKey) {
    setRest({ key: restKey, settled: false })
  }
  const still = restKey !== null && rest.key === restKey && rest.settled
  useEffect(() => {
    if (restKey === null) {
      return
    }
    const timer = window.setTimeout(
      () => setRest({ key: restKey, settled: true }),
      restKey === 'idle' ? 1500 : 6000
    )
    return () => window.clearTimeout(timer)
  }, [restKey])
  // Mounted once per shape; later changes go through update, so a state change eases instead of restarting.
  const latest = useRef({ fill, state, following, still })
  latest.current = { fill, state, following, still }
  useEffect(() => {
    if (!host.current || !definition) {
      return
    }
    const { fill: color, state, following, still } = latest.current
    const mounted = mountAvatar(host.current, {
      definition,
      color,
      state,
      ...facing(following, still),
      still,
      label: ''
    })
    avatar.current = mounted
    return () => {
      avatar.current = null
      mounted.destroy()
    }
  }, [definition])
  useEffect(() => {
    avatar.current?.update({
      color: fill,
      state,
      ...facing(following, still),
      still
    })
  }, [fill, state, following, still])
  return <span ref={host} aria-hidden className={cn('gent-shape', className)} />
}

const NO_VIEW = { yaw: 0, pitch: 0 }

function facing(following: boolean, still: boolean) {
  if (still) {
    return { followPointer: false, lookAt: GENT_STILL_FACING.gaze, view: GENT_STILL_FACING.view }
  }
  return { followPointer: following, lookAt: following ? null : GENT_FACING, view: NO_VIEW }
}

function useRowHovered(host: React.RefObject<HTMLElement | null>, rowSelector: string | undefined) {
  const [hovered, setHovered] = useState(false)
  useEffect(() => {
    const row = rowSelector ? host.current?.closest(rowSelector) : null
    if (!row) {
      return
    }
    const enter = (): void => setHovered(true)
    const leave = (): void => setHovered(false)
    row.addEventListener('pointerenter', enter)
    row.addEventListener('pointerleave', leave)
    return () => {
      row.removeEventListener('pointerenter', enter)
      row.removeEventListener('pointerleave', leave)
    }
  }, [host, rowSelector])
  return hovered
}
