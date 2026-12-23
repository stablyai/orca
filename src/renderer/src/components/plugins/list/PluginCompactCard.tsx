import { createElement, useState } from 'react'
import { BadgeCheck, Check } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { pluginOfficialLabel } from '../presentation/plugin-official-label'
import { pluginDisplayPublisher } from '../presentation/plugin-author'
import { pluginDisplayText } from '../../../../../shared/plugins/plugin-display-text'
import { servedPluginHostImages } from '../../../../../shared/plugins/images/plugin-image-url'
import {
  pluginInstallCountLabel,
  usePluginInstallCount
} from '../presentation/plugin-install-count'
import type { PluginListEntry } from './plugin-list-entries'
import { pluginFilterKinds } from './plugin-list-filter'
import { pluginEntryCategoryIcon } from './plugin-category-icons'
import type { PluginArtPalette } from './PluginCardArt'
import { paintableThemeColorOr } from '../../../../../shared/theme/theme-color-value-policy'

type PluginCompactCardProps = {
  entry: PluginListEntry
  palettes: readonly PluginArtPalette[]
  /** Chart position, shown before the picture. */
  rank?: number
  statusText?: string
  notice?: { text: string; tone: 'destructive' | 'warning' }
  chips?: React.ReactNode
  metaDetail?: string
  action: React.ReactNode
  onOpen: () => void
  onIntent?: () => void
  onIntentEnd?: () => void
}

function CompactThumb({
  entry,
  palettes
}: {
  entry: PluginListEntry
  palettes: readonly PluginArtPalette[]
}): React.JSX.Element {
  const cover =
    servedPluginHostImages(entry.installed?.images)?.cover ??
    servedPluginHostImages(entry.listing?.images)?.cover
  const [failedCover, setFailedCover] = useState<string | null>(null)
  const [kind] = pluginFilterKinds(entry)
  return (
    <div
      aria-hidden="true"
      className="relative flex aspect-[16/10] w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-muted text-muted-foreground @max-[420px]/plugin-row:hidden"
    >
      {cover && failedCover !== cover.url ? (
        <img
          src={cover.url}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
          onError={() => setFailedCover(cover.url)}
        />
      ) : palettes.length > 0 ? (
        // Why inline colour: a theme's own palette is its picture, as on the cover card.
        <div className="flex size-full">
          {palettes.slice(0, 2).map((palette, index) => (
            <div
              key={index === 0 ? 'first' : 'second'}
              className="flex flex-1 items-center justify-center"
              style={{ background: paintableThemeColorOr(palette.background, 'var(--background)') }}
            >
              <span
                className="size-2 rounded-full"
                style={{ background: paintableThemeColorOr(palette.accent, 'var(--primary)') }}
              />
            </div>
          ))}
        </div>
      ) : (
        createElement(pluginEntryCategoryIcon(entry, kind ?? ''), { className: 'size-4' })
      )}
    </div>
  )
}

/**
 * One plugin as a dense row card for long lists, after store listings: picture, name, who and
 * how many, one line of what it does, and the action. Same link and tab-stop model as PluginCard.
 */
export function PluginCompactCard({
  entry,
  palettes,
  rank,
  statusText,
  notice,
  chips,
  metaDetail,
  action,
  onOpen,
  onIntent,
  onIntentEnd
}: PluginCompactCardProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const publisher = pluginDisplayPublisher(entry, t)
  const installCount = usePluginInstallCount(entry)
  const meta =
    metaDetail ??
    (installCount !== null ? pluginInstallCountLabel(installCount, t, intlLocale) : null)
  return (
    <li
      data-plugin-key={entry.pluginKey}
      className="group/plugin-card @container/plugin-row relative flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-card px-3 py-2.5 transition-colors hover:border-foreground/20 hover:bg-accent/40 has-[[data-plugin-row-name]:focus-visible]:ring-2 has-[[data-plugin-row-name]:focus-visible]:ring-ring"
      onPointerEnter={onIntent}
      onPointerLeave={onIntentEnd}
    >
      {rank !== undefined ? (
        <span
          aria-hidden="true"
          className="w-5 shrink-0 text-center text-sm font-semibold tabular-nums text-muted-foreground"
        >
          {rank}
        </span>
      ) : null}
      <CompactThumb entry={entry} palettes={palettes} />
      <div className="flex min-w-0 flex-1 basis-28 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <h4 className="min-w-0 truncate text-sm font-medium">
            <button
              type="button"
              data-plugin-row-name=""
              aria-label={[rank ? `#${rank}` : null, entry.name, publisher, statusText]
                .filter(Boolean)
                .join(', ')}
              className="text-left outline-none after:absolute after:inset-0 after:content-['']"
              onClick={onOpen}
            >
              {entry.name}
            </button>
          </h4>
          {entry.official ? (
            <BadgeCheck
              className="plugin-security-chrome size-3.5 shrink-0 text-muted-foreground"
              role="img"
              aria-label={pluginOfficialLabel(t)}
            />
          ) : null}
          {entry.installed ? (
            <Check
              className="size-3.5 shrink-0 text-status-success"
              role="img"
              aria-label={t('auto.components.settings.PluginCardAction.installed', 'Installed')}
            />
          ) : null}
        </div>
        <p
          data-tone={notice?.tone}
          className="truncate text-xs text-muted-foreground data-[tone]:whitespace-normal data-[tone]:wrap-anywhere data-[tone=destructive]:text-destructive data-[tone=warning]:text-status-warning-text"
        >
          {notice?.text ?? pluginDisplayText(entry.description ?? '', entry.official, t)}
        </p>
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-muted-foreground">
          <span className="truncate">{[publisher, meta].filter(Boolean).join(' · ')}</span>
          {chips}
        </p>
      </div>
      <div className="relative z-10 ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
        {action}
      </div>
    </li>
  )
}
