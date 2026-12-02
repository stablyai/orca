// Gent's half of a bot's picture popover: a live face (any open-bot-avatar shape, in a colour) or the picture
// Orca's own picker sets. The switch says which one Gent shows; the phone and Slack always get the picture.
import { useLayoutEffect, useState } from 'react'
import { cn } from '@/lib/class-names'
import type { BotOnHost } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { setGentBotShape, useGentBotShape, type GentBotShape } from './gent-bot-faces'
import { GentLiveShape } from './GentBotFace'
import { GentShapeChoices, gentShapeDraft } from './GentShapeChoices'
import {
  endGentNewBotFace,
  setGentNewBotFace,
  startGentNewBotFace,
  useGentNewBotFace
} from './gent-new-bot-face'
import './gent-bots.css'

function GentPictureChoice({
  face,
  onFace,
  children
}: {
  face: GentBotShape | null
  onFace: (face: GentBotShape | null) => void
  /** Orca's picture picker. */
  children: React.ReactNode
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => gentShapeDraft(face))
  // A face set elsewhere while the popover is open shows here too.
  if (face && (face.shape !== draft.shape || face.color !== draft.color)) {
    setDraft({ shape: face.shape, color: face.color, colorPicked: true })
  }
  const showingFace = face !== null
  return (
    <div className="gent-picture-choice">
      <div className="gent-picture-tabs" role="tablist" aria-label="Picture kind">
        <button
          type="button"
          role="tab"
          aria-selected={showingFace}
          onClick={() => {
            if (!showingFace) {
              onFace({ shape: draft.shape, color: draft.color })
            }
          }}
        >
          Live face
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!showingFace}
          onClick={() => {
            if (showingFace) {
              onFace(null)
            }
          }}
        >
          Picture
        </button>
      </div>
      {showingFace ? (
        <div className="gent-picture-face" role="tabpanel">
          <GentLiveShape
            shape={draft.shape}
            color={draft.color}
            state="idle"
            followPointer
            live
            className="gent-picture-preview"
          />
          <GentShapeChoices
            compact
            draft={draft}
            onDraft={(next) => {
              setDraft(next)
              onFace({ shape: next.shape, color: next.color })
            }}
          />
          <p className="gent-picture-note">
            It moves with what the bot is doing. The phone and Slack get the picture instead.
          </p>
        </div>
      ) : (
        <div role="tabpanel">{children}</div>
      )}
    </div>
  )
}

/** A made bot's picture popover: a face pick saves at once, as Orca's picker does. */
export function GentBotPictureChoice({
  bot,
  children
}: {
  bot: Pick<Bot, 'id'> & BotOnHost
  children: React.ReactNode
}): React.JSX.Element {
  const face = useGentBotShape(bot)
  return (
    <GentPictureChoice face={face} onFace={(next) => setGentBotShape(bot, next)}>
      {children}
    </GentPictureChoice>
  )
}

/** New bot's picture popover: the face is kept for the bot until it is made. */
export function GentNewBotPictureChoice({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const face = useGentNewBotFace()
  return face === null ? (
    <>{children}</>
  ) : (
    <GentPictureChoice face={face === 'own' ? null : face} onFace={setGentNewBotFace}>
      {children}
    </GentPictureChoice>
  )
}

/** New bot's picture tile: the face picked for it, or Orca's tile for a picture. */
export function GentNewBotTile({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const face = useGentNewBotFace()
  useLayoutEffect(() => {
    startGentNewBotFace()
    return endGentNewBotFace
  }, [])
  return face && face !== 'own' ? (
    <GentLiveShape
      shape={face.shape}
      color={face.color}
      state="idle"
      hoverRow="button"
      className={cn('gent-face', className)}
    />
  ) : (
    <>{children}</>
  )
}
