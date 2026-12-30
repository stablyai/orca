import { Pipette } from 'lucide-react'
import {
  DEFAULT_REPO_BADGE_COLOR,
  REPO_COLORS,
  normalizeRepoBadgeColor
} from '../../../../../shared/repository/appearance/repo-badge-color'
import { ColorPicker } from '@/components/ui/color-picker'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const PRESETS = REPO_COLORS.filter((color) => color !== DEFAULT_REPO_BADGE_COLOR)

const cellClass =
  'group flex size-8 max-w-full items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring'
const dotClass =
  'flex size-5 items-center justify-center rounded-full transition-transform group-hover:scale-110 motion-reduce:transition-none'
const selectedClass = 'ring-2 ring-current ring-offset-2 ring-offset-dialog-surface'

/** Nine cells on the icon grid's columns: no color, the presets, then a custom color. */
export function BotFolderColorRow({
  color,
  onChange
}: {
  color: string | undefined
  onChange: (color: string | undefined) => void
}) {
  const t = useTranslate()
  const current = normalizeRepoBadgeColor(color)
  const custom = current !== null && !PRESETS.some((preset) => preset === current)
  const noColor = t('bots.folders.noColor', 'No color')
  const customLabel = custom
    ? t('bots.folders.customColor', 'Custom folder color {{color}}', { color: current })
    : t('bots.folders.chooseColor', 'Choose custom folder color')
  return (
    <div className="grid shrink-0 grid-cols-[repeat(9,minmax(0,2rem))] justify-between">
      <button
        type="button"
        aria-label={noColor}
        title={noColor}
        aria-pressed={!current}
        onClick={() => onChange(undefined)}
        className={cellClass}
      >
        <span
          className={cn(
            dotClass,
            'bg-muted-foreground text-muted-foreground',
            !current && selectedClass
          )}
        />
      </button>
      {PRESETS.map((preset) => (
        <button
          key={preset}
          type="button"
          aria-label={t('bots.folders.useColor', 'Use {{color}} folder color', { color: preset })}
          aria-pressed={preset === current}
          onClick={() => onChange(preset)}
          className={cellClass}
        >
          <span
            className={cn(dotClass, preset === current && selectedClass)}
            style={{ backgroundColor: preset, color: preset }}
          />
        </button>
      ))}
      <ColorPicker
        value={current ?? DEFAULT_REPO_BADGE_COLOR}
        onChange={onChange}
        selected={custom}
        label={customLabel}
        trigger={
          <button
            type="button"
            aria-label={customLabel}
            title={customLabel}
            aria-pressed={custom}
            className={cellClass}
          >
            <span
              className={cn(
                dotClass,
                custom ? selectedClass : 'bg-foreground/[0.08] text-muted-foreground'
              )}
              style={custom ? { backgroundColor: current, color: current } : undefined}
            >
              {!custom && <Pipette className="size-3" />}
            </span>
          </button>
        }
      />
    </div>
  )
}
