// The shapes and colours a face is picked from: every open-bot-avatar shape, then the swatches.
import { cn } from '@/lib/class-names'
import {
  GENT_SHAPE_COLORS,
  GENT_SHAPE_IDS,
  botShapeName,
  botShapeOwnColor,
  botShapeStill,
  type BotShapeId
} from './gent-bot-shapes'
import type { GentBotShape } from './gent-bot-faces'

/** Until a colour is picked, each shape shows in its own. */
export type GentShapeDraft = { shape: BotShapeId; color: string; colorPicked: boolean }

export function gentShapeDraft(face: GentBotShape | null): GentShapeDraft {
  return face
    ? { shape: face.shape, color: face.color, colorPicked: true }
    : { shape: 'cat', color: botShapeOwnColor('cat'), colorPicked: false }
}

export function GentShapeChoices({
  draft,
  onDraft,
  compact = false
}: {
  draft: GentShapeDraft
  onDraft: (draft: GentShapeDraft) => void
  /** Smaller tiles, for a popover. */
  compact?: boolean
}): React.JSX.Element {
  const { shape, color, colorPicked } = draft
  return (
    <>
      <div
        className={cn('gent-shape-grid', compact && 'gent-shape-grid-compact')}
        role="radiogroup"
        aria-label="Face"
      >
        {GENT_SHAPE_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={shape === id}
            aria-label={botShapeName(id)}
            title={botShapeName(id)}
            className="gent-shape-option"
            onClick={() =>
              onDraft({ ...draft, shape: id, color: colorPicked ? color : botShapeOwnColor(id) })
            }
          >
            <img
              src={botShapeStill(id, colorPicked ? color : botShapeOwnColor(id)) ?? undefined}
              alt=""
              draggable={false}
            />
          </button>
        ))}
      </div>
      <div
        className={cn('gent-shape-colors', compact && 'gent-shape-colors-compact')}
        role="radiogroup"
        aria-label="Colour"
      >
        {GENT_SHAPE_COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            role="radio"
            aria-checked={color === swatch}
            aria-label={swatch}
            className="gent-shape-color"
            style={{ background: swatch }}
            onClick={() => onDraft({ ...draft, color: swatch, colorPicked: true })}
          />
        ))}
      </div>
    </>
  )
}
