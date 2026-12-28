import { Copy, Image, MessageSquarePlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ZoomableImage } from '@/components/editor/document-images/ZoomableImage'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { BrowserGrabPayload } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { formatSingleGrabPayloadAsText } from '../../../../../../shared/browser/annotations/browser-element-clipboard'
import { useTranslate } from '@/i18n/use-translate'

export const formatGrabPayloadAsText = formatSingleGrabPayloadAsText

// Render page-controlled strings as escaped text; never HTML, markdown or automatic links.

function EscapedText({ text, className }: { text: string; className?: string }): React.JSX.Element {
  return <span className={className}>{text}</span>
}

function getNearbyTextRows(nearbyText: readonly string[]): { key: string; text: string }[] {
  const counts = new Map<string, number>()
  return nearbyText.map((text) => {
    const count = counts.get(text) ?? 0
    counts.set(text, count + 1)
    return { key: `${text}:${count}`, text }
  })
}

export default function GrabConfirmationSheet({
  payload,
  onCopy,
  onCopyScreenshot,
  onAttach,
  onCancel
}: {
  payload: BrowserGrabPayload
  onCopy: () => void
  onCopyScreenshot: (() => void) | null
  onAttach: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { target, page, nearbyText } = payload
  const nearbyTextRows = getNearbyTextRows(nearbyText)

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-background/98">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="rounded-md bg-indigo-500/10 px-2 py-0.5 text-xs font-medium text-indigo-400">
            {t('auto.components.browser.pane.GrabConfirmationSheet.f3575229df', 'Grab')}
          </div>
          <span className="text-sm text-muted-foreground">
            {t(
              'auto.components.browser.pane.GrabConfirmationSheet.50f7114f99',
              'Review before attaching. Captured page context may include visible site content.'
            )}
          </span>
        </div>
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onCancel}>
          <X className="size-4" />
        </Button>
      </div>

      {/* Content */}
      <ScrollArea className="flex-1 p-4">
        <div className="space-y-4">
          {/* Only PNG data URIs may populate the screenshot preview; reject crafted non-image URIs. */}
          {payload.screenshot?.dataUrl?.startsWith('data:image/png;base64,') ? (
            <div className="overflow-hidden rounded-lg border border-border/60">
              <ZoomableImage
                src={payload.screenshot.dataUrl}
                alt={t(
                  'auto.components.browser.pane.GrabConfirmationSheet.9c6ce0632a',
                  'Selected element screenshot'
                )}
                className="max-h-48 w-full object-contain bg-black/5"
              />
            </div>
          ) : null}

          {/* Element summary */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t(
                'auto.components.browser.pane.GrabConfirmationSheet.a759d8f866',
                'Selected Element'
              )}
            </h3>
            <div className="rounded-lg border border-border/60 bg-muted/20 p-3 text-sm">
              <div className="flex items-baseline gap-2">
                <span className="font-mono font-semibold text-foreground">
                  <EscapedText text={`<${target.tagName}>`} />
                </span>
                {target.accessibility.role ? (
                  <span className="text-xs text-muted-foreground">
                    {t('auto.components.browser.pane.GrabConfirmationSheet.d053db279d', 'role=')}
                    <EscapedText text={target.accessibility.role} />
                  </span>
                ) : null}
              </div>
              {target.accessibility.accessibleName ? (
                <div className="mt-1 text-muted-foreground">
                  {t(
                    'auto.components.browser.pane.GrabConfirmationSheet.accessibleNameOpenQuote',
                    '"'
                  )}
                  <EscapedText text={target.accessibility.accessibleName} />
                  {t('auto.components.browser.pane.GrabConfirmationSheet.eb98a0971a', '"')}
                </div>
              ) : null}
              <div className="mt-1 font-mono text-xs text-muted-foreground/70">
                <EscapedText text={target.selector} />
              </div>
              <div className="mt-1 text-xs text-muted-foreground/60">
                {Math.round(target.rectViewport.width)}x{Math.round(target.rectViewport.height)}
              </div>
            </div>
          </div>

          {/* Page info */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('auto.components.browser.pane.GrabConfirmationSheet.9098b118ab', 'Page')}
            </h3>
            <div className="rounded-lg border border-border/60 bg-muted/20 p-3 text-sm">
              <div className="font-medium text-foreground">
                <EscapedText
                  text={
                    page.title ||
                    t('auto.components.browser.pane.GrabConfirmationSheet.405bb315da', 'Untitled')
                  }
                />
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground/70">
                <EscapedText text={page.sanitizedUrl} />
              </div>
            </div>
          </div>

          {/* HTML snippet */}
          {target.htmlSnippet ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t('auto.components.browser.pane.GrabConfirmationSheet.7d1480fbf1', 'HTML')}
              </h3>
              <pre className="max-h-32 overflow-auto rounded-lg border border-border/60 bg-muted/20 p-3 font-mono text-xs text-foreground/80 scrollbar-sleek">
                <EscapedText text={target.htmlSnippet} />
              </pre>
            </div>
          ) : null}

          {/* Nearby text */}
          {nearbyText.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t(
                  'auto.components.browser.pane.GrabConfirmationSheet.effd75e330',
                  'Nearby Context'
                )}
              </h3>
              <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
                <ul className="list-inside list-disc space-y-0.5 text-sm text-muted-foreground">
                  {nearbyTextRows.map((row) => (
                    <li key={row.key}>
                      <EscapedText text={row.text} />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
        </div>
      </ScrollArea>

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-4 py-3">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('auto.components.browser.pane.GrabConfirmationSheet.87d97bdd6d', 'Cancel')}
        </Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={onCopy}>
          <Copy className="size-3.5" />
          {t('auto.components.browser.pane.GrabConfirmationSheet.26fd87f4df', 'Copy')}
        </Button>
        {onCopyScreenshot ? (
          <Button variant="outline" size="sm" className="gap-1.5" onClick={onCopyScreenshot}>
            <Image className="size-3.5" />
            {t('auto.components.browser.pane.GrabConfirmationSheet.7095e98362', 'Copy Screenshot')}
          </Button>
        ) : null}
        <Button size="sm" className="gap-1.5" onClick={onAttach}>
          <MessageSquarePlus className="size-3.5" />
          {t('auto.components.browser.pane.GrabConfirmationSheet.314a0aaa5b', 'Attach to AI')}
        </Button>
      </div>
    </div>
  )
}
