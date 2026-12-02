// Gent's face picker: an open-bot-avatar shape as the bot's picture, in a colour, previewed acting out each state.
import { useState } from 'react'
import type { AvatarState } from 'open-bot-avatar'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { BotOnHost } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { botShapeName } from './gent-bot-shapes'
import { GentShapeChoices, gentShapeDraft } from './GentShapeChoices'
import { setGentBotShape, useGentBotShape } from './gent-bot-faces'
import { GentLiveShape } from './GentBotFace'

type FacedBot = Pick<Bot, 'id' | 'name'> & BotOnHost

const PREVIEW_STATES: { state: AvatarState; label: string }[] = [
  { state: 'idle', label: 'Resting' },
  { state: 'thinking', label: 'Thinking' },
  { state: 'working', label: 'Working' },
  { state: 'waiting', label: 'Needs you' },
  { state: 'blocked', label: 'Stuck' },
  { state: 'done', label: 'Done' }
]

export function GentShapePicker({
  bot,
  open,
  onOpenChange
}: {
  bot: FacedBot
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="list" showCloseButton>
        {open ? <GentShapeChoice bot={bot} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function GentShapeChoice({ bot, onDone }: { bot: FacedBot; onDone: () => void }) {
  const current = useGentBotShape(bot)
  const [draft, setDraft] = useState(() => gentShapeDraft(current))
  const { shape, color } = draft
  const [preview, setPreview] = useState<AvatarState>('idle')
  return (
    <>
      <DialogHeader>
        <DialogTitle>Choose {bot.name}’s face</DialogTitle>
        <DialogDescription>
          It moves with what {bot.name} is doing. Gent shows it wherever {bot.name} appears; the
          phone keeps {bot.name}’s own picture.
        </DialogDescription>
      </DialogHeader>
      <div className="gent-shape-picker">
        <div className="gent-shape-stage">
          <GentLiveShape
            shape={shape}
            color={color}
            state={preview}
            followPointer
            live
            className="gent-shape-preview"
          />
          <div className="gent-shape-states" role="group" aria-label="Preview">
            {PREVIEW_STATES.map(({ state, label }) => (
              <button
                key={state}
                type="button"
                className="gent-shape-state"
                aria-pressed={preview === state}
                onClick={() => setPreview(state)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <GentShapeChoices draft={draft} onDraft={setDraft} />
      </div>
      <DialogFooter
        start={
          current ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setGentBotShape(bot, null)
                onDone()
              }}
            >
              Use its own picture
            </Button>
          ) : null
        }
      >
        <Button
          size="sm"
          onClick={() => {
            setGentBotShape(bot, { shape, color })
            onDone()
          }}
        >
          Use {botShapeName(shape)}
        </Button>
      </DialogFooter>
    </>
  )
}
