import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react'
import type { PluginHostImages } from '../../../../../shared/plugins/images/plugin-image-url'
import { useTranslate } from '@/i18n/use-translate'
import { PluginCardArt, type PluginArtPalette } from '../list/PluginCardArt'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { pluginArtShortcut, pluginArtTypes } from '../list/PluginRowArt'
import { PluginImage } from '../presentation/PluginImage'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog'

/** The page's 16:10 picture: the author's cover, else (also when it fails to load) the card's drawn art. Space is reserved. */
export function PluginPageHero({
  entry,
  images,
  palettes
}: {
  entry: PluginListEntry
  images: PluginHostImages | undefined
  palettes: readonly PluginArtPalette[]
}): React.JSX.Element {
  return (
    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-xl border border-border/70 bg-muted/40">
      <PluginImage
        image={images?.cover}
        alt={images?.cover?.alt}
        className="absolute inset-0 size-full"
        fallback={
          <PluginCardArt
            types={pluginArtTypes(entry)}
            shortcut={pluginArtShortcut(entry)}
            fileType={entry.listing?.release?.fileTypes?.[0] ?? null}
            palettes={palettes}
            tintKey={entry.pluginKey}
            fill
          />
        }
      />
    </div>
  )
}

/** Screenshots as a scroll-snap strip; each opens large with its alt text, caption and position.
 *  A screenshot that is the cover (same verified bytes) isn't repeated. */
export function PluginScreenshots({
  images
}: {
  images: PluginHostImages | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState<number | null>(null)
  const thumbs = useRef<(HTMLButtonElement | null)[]>([])
  const returnTo = useRef<number | null>(null)
  // Why the URL: it names the verified bytes by hash, so equal URLs are the same picture.
  const shots = (images?.screenshots ?? []).filter((shot) => shot.url !== images?.cover?.url)
  const missingShot = (
    <span className="flex aspect-[16/10] items-center justify-center text-muted-foreground">
      <ImageOff className="size-5" aria-hidden="true" />
    </span>
  )
  const shown = open === null ? null : (shots[open] ?? null)
  const step = (delta: number): void =>
    setOpen((current) =>
      current === null || shots.length === 0
        ? current
        : (current + delta + shots.length) % shots.length
    )
  return (
    <Collapse open={shots.length > 0}>
      <section className="pt-6">
        <h3 className="mb-2 flex items-baseline gap-2 px-0.5 text-2xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
          {t('auto.components.settings.PluginPageHero.screenshots', 'Screenshots')}
          <span className="font-normal tracking-normal normal-case">{shots.length}</span>
        </h3>
        <ul className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 scrollbar-sleek">
          {shots.map((shot, index) => (
            <li key={shot.url} className="w-60 shrink-0 snap-start">
              <button
                ref={(node) => {
                  thumbs.current[index] = node
                }}
                type="button"
                className="relative block w-full overflow-hidden rounded-lg border border-border/70 bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={t(
                  'auto.components.settings.PluginPageHero.openScreenshot',
                  'Open screenshot: {{value0}}',
                  { value0: shot.alt }
                )}
                onClick={() => {
                  returnTo.current = index
                  setOpen(index)
                }}
              >
                <PluginImage
                  image={shot}
                  lazy
                  className="block aspect-[16/10] w-full"
                  fallback={missingShot}
                />
              </button>
            </li>
          ))}
        </ul>
        <Dialog open={shown !== null} onOpenChange={(next) => !next && setOpen(null)}>
          <DialogContent
            scrollable
            className="sm:max-w-5xl"
            onCloseAutoFocus={(event) => {
              // Why: the dialog opened from a thumbnail, so focus goes back to that one.
              event.preventDefault()
              thumbs.current[returnTo.current ?? 0]?.focus()
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault()
                step(1)
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault()
                step(-1)
              }
            }}
          >
            <DialogTitle className="sr-only">{shown?.alt ?? ''}</DialogTitle>
            {shown ? (
              <>
                {/* Why the top margin: the close button sits above the image, never over it. */}
                <div className="relative mt-6 overflow-hidden rounded-lg">
                  <PluginImage
                    image={shown}
                    alt={shown.alt}
                    className="block max-h-[calc(100vh-14rem)] w-full object-contain"
                    fallback={missingShot}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <DialogDescription className="min-w-0 flex-1">
                    {shown.caption ?? shown.alt}
                  </DialogDescription>
                  {shots.length > 1 ? (
                    <>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {t(
                          'auto.components.settings.PluginPageHero.position',
                          '{{value0}} of {{value1}}',
                          { value0: (open ?? 0) + 1, value1: shots.length }
                        )}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t(
                          'auto.components.settings.PluginPageHero.previous',
                          'Previous screenshot'
                        )}
                        onClick={() => step(-1)}
                      >
                        <ChevronLeft />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t(
                          'auto.components.settings.PluginPageHero.next',
                          'Next screenshot'
                        )}
                        onClick={() => step(1)}
                      >
                        <ChevronRight />
                      </Button>
                    </>
                  ) : null}
                </div>
              </>
            ) : null}
          </DialogContent>
        </Dialog>
      </section>
    </Collapse>
  )
}
