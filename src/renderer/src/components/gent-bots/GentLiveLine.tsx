import { useEffect, useState } from 'react'
import { BotAvatarTile } from '../bots/BotAvatar'
import type { BotChatIdentity } from '../bots/use-bot-chat-identity'
import { useNativeChatElapsedSeconds } from '../native-chat/conversation/turns/use-native-chat-elapsed-seconds'
import { describeNativeChatTurnStatus } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatLiveLine } from '../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { gentWorkingPhrase, type GentLiveWork } from './gent-working-phrase'
import { GentLiveShape } from './GentBotFace'
import './gent-bots.css'

const EXIT_DELAY_MS = 500
const ELAPSED_AFTER_SECONDS = 5

/** Stays true for a moment after `visible` drops, so words between two steps don't flicker the line. */
function useExitDelay(visible: boolean): boolean {
  const [lingering, setLingering] = useState(visible)
  if (visible && !lingering) {
    setLingering(true)
  }
  useEffect(() => {
    if (visible) {
      return
    }
    const timer = setTimeout(() => setLingering(false), EXIT_DELAY_MS)
    return () => clearTimeout(timer)
  }, [visible])
  return visible || lingering
}

/** The old phrase fades up and out while the new one fades in under it. */
function GentWorkingPhrase({ text, shines }: { text: string; shines: boolean }): React.JSX.Element {
  const [current, setCurrent] = useState({ text, key: 0 })
  const [leaving, setLeaving] = useState<{ text: string; key: number } | null>(null)
  if (text !== current.text) {
    setLeaving(current)
    setCurrent({ text, key: current.key + 1 })
  }
  return (
    <span className="gent-working-phrase">
      {leaving ? (
        <span
          key={leaving.key}
          className="gent-working-phrase-out"
          aria-hidden="true"
          onAnimationEnd={() => setLeaving(null)}
        >
          {leaving.text}
        </span>
      ) : null}
      <span key={current.key} className="gent-working-phrase-in">
        <span className={shines ? 'shimmer shimmer-duration-2250 shimmer-steps-40' : undefined}>
          {current.text}
        </span>
      </span>
    </span>
  )
}

/** OpenBot-style live line for a bot's chat: the bot's face and what it is doing, in plain words. */
export function GentLiveLine({
  line,
  bot,
  work
}: {
  line: NativeChatLiveLine
  bot: BotChatIdentity | null | undefined
  work: GentLiveWork
}): React.JSX.Element {
  // The reply arriving is the bot's own words: the line steps aside until the next step.
  const shown = useExitDelay(work.newest !== 'words')
  const elapsedSeconds = useNativeChatElapsedSeconds(work.startedAt, true)
  const { duration } = describeNativeChatTurnStatus({ workedSeconds: null, elapsedSeconds })
  const shape = bot?.gentShape ?? null
  const phrase = gentWorkingPhrase(work, line)
  return (
    <div className="gent-working" data-shown={shown}>
      <div className="gent-working-row">
        {bot ? (
          <span className="gent-working-avatar" aria-hidden="true">
            {shape ? (
              // The shape acts out the step itself, so it needs no breathing.
              <GentLiveShape
                shape={shape.shape}
                color={shape.color}
                state={phrase === 'Thinking' ? 'thinking' : 'working'}
                className="size-7"
              />
            ) : (
              <span className="gent-working-face">
                <BotAvatarTile
                  src={bot.src}
                  outfit={bot.outfit}
                  fallback={bot.fallback}
                  className="size-7 text-sm"
                />
              </span>
            )}
          </span>
        ) : null}
        <span className="gent-working-text" role="status">
          {bot ? <span className="sr-only">{bot.name}: </span> : null}
          <GentWorkingPhrase text={phrase} shines={!line.stopping} />
          {elapsedSeconds >= ELAPSED_AFTER_SECONDS ? (
            <span className="gent-working-time" aria-hidden="true">
              {duration}
            </span>
          ) : null}
        </span>
      </div>
    </div>
  )
}
