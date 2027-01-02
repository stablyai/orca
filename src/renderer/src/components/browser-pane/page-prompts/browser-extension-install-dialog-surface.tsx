import { Puzzle } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogError } from '@/components/ui/dialog-parts'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { browserExtensionHostWarning } from '#shared/browser/extensions/browser-extension-permission-warnings'
import type { BrowserExtensionInstallPromptRequest } from '#shared/browser/extensions/browser-extension-webstore'
import {
  browserExtensionUnsupportedFeatureLabels,
  describeBrowserExtensionAccess
} from '../assemble-chrome/extensions/browser-extension-permission-messages'
import { browserExtensionRemovalDescription } from '../assemble-chrome/extensions/browser-extension-removal-description'

const MAX_ICON_TILES = 8

type PromptExtension = NonNullable<BrowserExtensionInstallPromptRequest['extensions']>[number]

// Why an outline: an inset shadow paints under an <img>, an outline paints over it.
const ICON_RING = 'outline-1 -outline-offset-1 outline-white/14'

function ExtensionIcon({
  extension,
  className,
  focusable = false
}: {
  extension: PromptExtension
  className: string
  focusable?: boolean
}): React.JSX.Element {
  const shared = cn(
    'shrink-0',
    ICON_RING,
    focusable &&
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    className
  )
  const label = focusable ? extension.name : undefined
  return extension.iconDataUrl ? (
    <img
      src={extension.iconDataUrl}
      alt={label ?? ''}
      title={label}
      tabIndex={focusable ? 0 : undefined}
      className={shared}
    />
  ) : (
    <span
      role={focusable ? 'img' : undefined}
      aria-label={label}
      aria-hidden={focusable ? undefined : true}
      title={label}
      tabIndex={focusable ? 0 : undefined}
      className={cn(shared, 'flex items-center justify-center bg-muted text-muted-foreground')}
    >
      <Puzzle className="size-3/5" />
    </span>
  )
}

function DetailsSection({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">{label}</div>
      {children}
    </div>
  )
}

/** Keyed by request so the details start closed for every prompt. */
function PromptBody({ request }: { request: BrowserExtensionInstallPromptRequest }) {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const { name } = request
  const batch = request.kind === 'install' ? request.extensions : undefined
  const asksAccess = request.kind !== 'uninstall'
  const access = asksAccess
    ? describeBrowserExtensionAccess(request.permissions, request.hostPermissions, t)
    : []
  const unsupported = asksAccess
    ? browserExtensionUnsupportedFeatureLabels(request.permissions)
    : []
  const profile =
    request.kind === 'install' && request.profileLabel
      ? translateBrowserSessionProfileLabel(request.profileLabel)
      : null
  const summary =
    access.length === 0
      ? t('browserExtensions.install.noAccessSummary', 'No access to website data')
      : browserExtensionHostWarning(request.hostPermissions)?.kind === 'allSites'
        ? t('browserExtensions.install.allSitesSummary', 'Full access to all websites')
        : access[0]
  const moreCount = Math.max(access.length - 1, 0)
  const shownIcons =
    batch && batch.length > MAX_ICON_TILES ? batch.slice(0, MAX_ICON_TILES - 1) : batch
  const hasDetails =
    moreCount > 0 || batch !== undefined || profile !== null || unsupported.length > 0

  const accessLine = (
    <span className="wrap-anywhere">
      {summary}
      {hasDetails ? (
        <span className="whitespace-nowrap">
          <span aria-hidden className="px-1">
            ·
          </span>
          <Button
            type="button"
            variant="link-underlined"
            size="inlineInherit"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            {detailsOpen
              ? t('browserExtensions.install.hideDetails', 'Hide')
              : moreCount > 0
                ? t('browserExtensions.install.moreDetails', '{{count}} more', {
                    count: moreCount
                  })
                : t('browserExtensions.install.details', 'Details')}
          </Button>
        </span>
      ) : null}
    </span>
  )

  const title =
    request.kind === 'permissions'
      ? t('browserExtensions.permissions.title', 'Allow {{name}} more access?', { name })
      : request.kind === 'uninstall'
        ? t('browserExtensions.uninstall.title', 'Remove {{name}}?', { name })
        : batch
          ? t('browserExtensions.install.batchTitle', 'Add {{count}} extensions?', {
              count: batch.length,
              defaultValue_one: 'Add {{count}} extension?'
            })
          : t('browserExtensions.install.title', 'Add {{name}}?', { name })

  // Why only the body scrolls: the approve button must stay visible.
  // Why the bottom padding: the scroll fade covers it, so text is dimmed only while more lies below.
  // Why a Tab stop: without a Details toggle, the keyboard has no other way to scroll the text.
  const needsTabStop = asksAccess && !hasDetails
  return (
    <div
      role={needsTabStop ? 'region' : undefined}
      aria-label={needsTabStop ? t('browserExtensions.install.accessLabel', 'Access') : undefined}
      tabIndex={needsTabStop ? 0 : undefined}
      className="-m-1 -mb-4 min-h-0 scroll-pb-4 space-y-3 overflow-y-auto rounded-md p-1 pb-4 scrollbar-sleek mask-b-from-[calc(100%-1rem)] focus-visible:mask-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <DialogHeader>
        <div className="flex items-start gap-3">
          {batch ? null : request.iconDataUrl ? (
            <img src={request.iconDataUrl} alt="" className="size-10 shrink-0 rounded-md" />
          ) : (
            <Puzzle className="size-10 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <DialogTitle title={batch ? undefined : name}>
              <span className={cn(!batch && 'line-clamp-2')}>{title}</span>
            </DialogTitle>
            <DialogDescription>
              {request.kind === 'install'
                ? accessLine
                : request.kind === 'permissions'
                  ? t(
                      'browserExtensions.permissions.description',
                      'It is asking for access it did not have when you added it.'
                    )
                  : // Why the Settings wording: removing from the store page removes it from every profile too.
                    browserExtensionRemovalDescription('webstore', t)}
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      {request.kind === 'permissions' ? (
        <p className="text-[13px] text-muted-foreground">{accessLine}</p>
      ) : null}

      {batch && shownIcons ? (
        <div className="flex flex-wrap gap-1.5">
          {shownIcons.map((extension) => (
            <ExtensionIcon
              key={extension.name}
              extension={extension}
              focusable
              className="size-7 rounded-[7px]"
            />
          ))}
          {batch.length > shownIcons.length ? (
            <span className="flex h-7 min-w-7 items-center justify-center rounded-[7px] bg-muted px-1.5 text-xs font-semibold text-muted-foreground">
              +{batch.length - shownIcons.length}
            </span>
          ) : null}
        </div>
      ) : null}

      <Collapse open={detailsOpen} className="-mt-3 flow-root">
        <div className="scrollbar-sleek flex max-h-60 flex-col gap-3 overflow-y-auto pt-3 text-[13px] wrap-anywhere">
          {access.length > 0 ? (
            <DetailsSection label={t('browserExtensions.install.accessLabel', 'Access')}>
              <ul className="list-disc space-y-0.5 pl-5">
                {access.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </DetailsSection>
          ) : null}
          {batch ? (
            <DetailsSection label={t('browserExtensions.install.extensionsLabel', 'Extensions')}>
              {batch.map((extension) => (
                <div key={extension.name} className="flex min-w-0 items-center gap-2 py-0.5">
                  <ExtensionIcon extension={extension} className="size-[18px] rounded-[5px]" />
                  <span className="min-w-0">{extension.name}</span>
                </div>
              ))}
            </DetailsSection>
          ) : null}
          {profile ? (
            <DetailsSection label={t('browserExtensions.install.profileLabel', 'Profile')}>
              {profile}
            </DetailsSection>
          ) : null}
          {unsupported.length > 0 ? (
            <DetailsSection
              label={t('browserExtensions.install.unsupportedLabel', 'Not in Orca yet')}
            >
              {unsupported.map((feature) => (
                <div key={feature} className="first-letter:uppercase">
                  {feature}
                </div>
              ))}
            </DetailsSection>
          ) : null}
        </div>
      </Collapse>
    </div>
  )
}

export function BrowserExtensionInstallDialogSurface({
  activeRequest,
  respondingRequestId,
  failed,
  respond
}: {
  activeRequest: BrowserExtensionInstallPromptRequest | null
  respondingRequestId: string | null
  failed: boolean
  respond: (accepted: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Keep the last request on screen while the dialog animates closed.
  const [lastRequest, setLastRequest] = useState(activeRequest)
  if (activeRequest && activeRequest !== lastRequest) {
    setLastRequest(activeRequest)
  }
  const displayed = activeRequest ?? lastRequest
  const contentRef = useRef<HTMLDivElement>(null)
  // initialFocus only runs on mount; the next prompt can replace this one in the open dialog.
  useLayoutEffect(() => {
    contentRef.current?.focus()
  }, [displayed?.requestId])

  const isInstall = displayed?.kind !== 'uninstall'
  const isPermissionRequest = displayed?.kind === 'permissions'
  const busy = displayed !== null && respondingRequestId === displayed.requestId

  return (
    <Dialog open={activeRequest !== null} onOpenChange={(open) => !open && respond(false)}>
      <DialogContent
        ref={contentRef}
        surface="security"
        size="form"
        // Opens by itself, so it must never sit behind a z-80 close question.
        className="z-[80] max-h-[calc(100vh-3rem)] grid-rows-[minmax(0,1fr)_auto] sm:max-w-md"
        overlayClassName="z-[80]"
        initialFocus="dialog"
      >
        {displayed ? <PromptBody key={displayed.requestId} request={displayed} /> : null}

        {failed ? (
          <DialogError>
            {t(
              'browser.prompts.answerFailed',
              "Your answer didn't go through. Try again, or cancel and start over."
            )}
          </DialogError>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => respond(false)}>
            {isPermissionRequest
              ? t('browserExtensions.permissions.deny', 'Deny')
              : t('browserExtensions.install.cancel', 'Cancel')}
          </Button>
          {isInstall ? (
            <Button type="button" disabled={busy} onClick={() => respond(true)}>
              {isPermissionRequest
                ? t('browserExtensions.permissions.confirm', 'Allow')
                : t('browserExtensions.install.add', 'Add')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => respond(true)}
            >
              {t('browserExtensions.uninstall.confirm', 'Remove')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
