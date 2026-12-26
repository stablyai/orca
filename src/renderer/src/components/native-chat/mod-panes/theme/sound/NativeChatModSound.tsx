import { useContext, useEffect, useRef, type RefObject } from 'react'
import {
  isToolCallBlock,
  type NativeChatMessage
} from '../../../../../../../shared/native-chat/native-chat-types'
import { NativeChatModSitesContext } from '../../native-chat-mod-panes-context'
import { ModSoundPlayer } from './mod-sound-player'
import { useModSoundMode } from './mod-sound-preference'
import type { ModSound, ModSoundCue } from './mod-sound-spec'
import { useModSound } from './use-mod-sound'
import { useWindowInUse } from './use-window-in-use'

type Moment = {
  messages: readonly NativeChatMessage[]
  isWorking: boolean
  failed: boolean
  prompting: boolean
}

// Enough of the end to hold what one update adds.
const TAIL = 12

type Seen = { users: string; tools: string; compactions: string; working: boolean; asked: boolean }

function look({ messages, isWorking, prompting }: Moment): Seen {
  const seen: Seen = {
    users: '',
    tools: '',
    compactions: '',
    working: isWorking,
    asked: prompting
  }
  for (const message of messages.slice(-TAIL)) {
    if (message.role === 'user') {
      seen.users = message.id
    }
    for (const block of message.blocks) {
      if (isToolCallBlock(block)) {
        seen.tools = block.callId ?? message.id
      } else if (block.type === 'text' && block.presentation === 'compaction') {
        seen.compactions = message.id
      }
    }
  }
  return seen
}

function cuesBetween(before: Seen, now: Seen, failed: boolean): ModSoundCue[] {
  const cues: ModSoundCue[] = []
  if (now.users !== before.users && now.users) {
    cues.push('send')
  }
  if (now.tools !== before.tools && now.tools && now.working) {
    cues.push('tool')
  }
  if (now.compactions !== before.compactions && now.compactions) {
    cues.push('compact')
  }
  if (now.asked && !before.asked) {
    cues.push('ask')
  }
  if (before.working && !now.working) {
    cues.push(failed ? 'error' : 'done')
  }
  return cues
}

/** Plays the sound of the chat's mod theme, while the person has it on and the chat in view. */
export function NativeChatModSound({
  active,
  transcript,
  ...moment
}: Moment & {
  active: boolean
  transcript: RefObject<HTMLElement | null>
}): React.JSX.Element | null {
  const sound = useModSound(useContext(NativeChatModSitesContext))
  const mode = useModSoundMode()
  return sound !== null && mode !== 'off' && active ? (
    <Playing sound={sound} ambience={mode === 'all'} transcript={transcript} {...moment} />
  ) : null
}

function Playing({
  sound,
  ambience,
  transcript,
  ...moment
}: Moment & {
  sound: ModSound
  ambience: boolean
  transcript: RefObject<HTMLElement | null>
}): null {
  const player = useRef<ModSoundPlayer | null>(null)
  const inUse = useWindowInUse()
  const plays = ambience && inUse && !moment.prompting
  useEffect(() => {
    const own = new ModSoundPlayer()
    player.current = own
    return () => {
      player.current = null
      own.close()
    }
  }, [])
  const bed = JSON.stringify(plays ? sound.ambience : null)
  useEffect(() => {
    player.current?.setAmbience(JSON.parse(bed))
  }, [bed])
  const seen = useRef<Seen | null>(null)
  useEffect(() => {
    const now = look(moment)
    const before = seen.current
    seen.current = now
    if (before) {
      for (const name of cuesBetween(before, now, moment.failed)) {
        const cue = sound.cues[name]
        if (cue) {
          player.current?.cue(cue)
        }
      }
    }
  })
  const click = sound.cues.click
  useEffect(() => {
    const root = transcript.current
    if (!click || !root) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      const { target } = event
      // Only the bare ground: the scroller itself or its empty margins.
      if (
        target instanceof Element &&
        target.matches('[data-native-chat-scroll], .native-chat-transcript-inset')
      ) {
        const { left, width } = root.getBoundingClientRect()
        player.current?.cue(click, (event.clientX - left) / Math.max(1, width))
      }
    }
    root.addEventListener('pointerdown', onPointerDown)
    return () => root.removeEventListener('pointerdown', onPointerDown)
  }, [click, transcript])
  return null
}
