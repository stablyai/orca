import { useRef, useState, type RefObject } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/orca-profiles/orca-cloud-team-policy'
import { ArtifactPublishedLinkPanel } from './ArtifactPublishedLinkPanel'
import { ArtifactSharingOffNotice } from './ArtifactSharingOffNotice'
import { ArtifactSignInPrompt } from './ArtifactSignInPrompt'
import { useDismissOnEmbeddedPageFocus } from './use-dismiss-on-embedded-page-focus'
import { usePublishedArtifactLink } from './use-published-artifact-link'
import {
  publishArtifactFromSurface,
  type ArtifactRequestSource,
  type PreparedArtifactRequest
} from './artifact-publish-flow'
import { OrcaSignInWaitNotice } from '../orca-profiles/OrcaSignInProgress'
import { appStoreActions } from '@/store/actions'

export function ArtifactPublishButton({
  sourceKey,
  createRequest,
  className,
  variant = 'ghost',
  size = 'icon-sm',
  disabled,
  anchorRef,
  open: controlledOpen,
  onOpenChange
}: {
  sourceKey: string
  createRequest: ArtifactRequestSource
  className?: string
  /** For a toolbar whose other buttons use a different style. */
  variant?: React.ComponentProps<typeof Button>['variant']
  size?: React.ComponentProps<typeof Button>['size']
  disabled?: boolean
} & (
  | { anchorRef?: never; open?: never; onOpenChange?: never }
  | {
      anchorRef?: RefObject<HTMLButtonElement | null>
      open: boolean
      onOpenChange: (open: boolean) => void
    }
)): React.JSX.Element {
  const t = useTranslate()
  const [ownOpen, setOwnOpen] = useState(false)
  const open = controlledOpen ?? ownOpen
  const setOpen = onOpenChange ?? setOwnOpen
  const [publishing, setPublishing] = useState(false)
  // A read whose notice the sharer has to see before it goes out.
  const [heldFor, setHeldFor] = useState<{
    sourceKey: string
    prepared: PreparedArtifactRequest
  } | null>(null)
  // Only for the source it was read from: a surface that moved on to another file drops it.
  const held = heldFor?.sourceKey === sourceKey && open ? heldFor.prepared : null
  const setHeld = (prepared: PreparedArtifactRequest | null): void =>
    setHeldFor(prepared ? { sourceKey, prepared } : null)
  const popoverContentRef = useRef<HTMLDivElement>(null)
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const settings = useAppStoreKey('settings')
  const signedIn = authStatus?.state === 'connected'
  const teamBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
  const sharingEnabled = !teamBlocked && settings?.artifactSharingEnabled === true
  const accountKey =
    authStatus?.state === 'connected'
      ? JSON.stringify([
          authStatus.activeProfileId,
          authStatus.cloud?.userId ?? null,
          authStatus.cloud?.cloudProfileId ?? null,
          authStatus.cloud?.activeOrgId ?? null
        ])
      : null
  const lookupKey = accountKey ? JSON.stringify([accountKey, sourceKey]) : null
  const busy = publishing
  const blocked = disabled || busy

  const publishedLinkLookup = usePublishedArtifactLink({ sourceKey, lookupKey, open })
  const { status: lookupStatus, shareUrl: publishedLink } = publishedLinkLookup
  const checkingLink = signedIn && lookupStatus !== 'loaded' && lookupStatus !== 'error'
  const dismissedByExternalFocusRef = useDismissOnEmbeddedPageFocus(open && !busy, setOpen)

  const publish = async (): Promise<void> => {
    if (blocked || !signedIn || !sharingEnabled) {
      return
    }
    setPublishing(true)
    try {
      const confirmed = held
      setHeld(null)
      const result = confirmed
        ? await publishArtifactFromSurface(async () => confirmed.request)
        : await publishArtifactFromSurface(createRequest, setHeld)
      if (result) {
        publishedLinkLookup.recordPublished(result.item.shareUrl)
      }
    } finally {
      setPublishing(false)
    }
  }

  const openArtifactsSettings = (): void => {
    setOpen(false)
    openSettingsTarget({ pane: 'artifacts', repoId: null })
    openSettingsPage()
  }

  const label = t('auto.components.artifacts.ArtifactPublishButton.a4a49da6af', 'Share as artifact')
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!busy) {
          setHeld(null)
          setOpen(nextOpen)
        }
      }}
    >
      {anchorRef ? (
        <PopoverAnchor
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DOM refs are transiently null before mount, though Radix's virtualRef type omits that lifecycle state.
          virtualRef={anchorRef as RefObject<HTMLButtonElement>}
        />
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant={variant}
                size={size}
                className={cn('shrink-0', className)}
                disabled={blocked}
                aria-label={label}
              >
                {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
      )}

      <PopoverContent
        ref={popoverContentRef}
        tabIndex={-1}
        align="end"
        sideOffset={6}
        className="w-80 p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          popoverContentRef.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={(event) => {
          if (dismissedByExternalFocusRef.current) {
            dismissedByExternalFocusRef.current = false
            event.preventDefault()
            return
          }
          if (!anchorRef) {
            return
          }
          event.preventDefault()
          anchorRef.current?.focus({ preventScroll: true })
        }}
      >
        <div className="space-y-1 border-b border-border/60 px-4 py-3.5">
          <h3 className="text-sm font-semibold">
            {t('auto.components.artifacts.ArtifactPublishButton.confirmTitle', 'Share as artifact')}
          </h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {publishedLink
              ? t(
                  'auto.components.artifacts.ArtifactPublishButton.publishedDescription',
                  'Anyone with this link can view the shared file.'
                )
              : t(
                  'auto.components.artifacts.ArtifactPublishButton.confirmDescription',
                  'This publishes the current file at a link anyone with the URL can view.'
                )}
          </p>
        </div>

        <div className="space-y-3 p-4">
          {!signedIn ? (
            <ArtifactSignInPrompt
              configured={authStatus?.configured === true}
              reconnectRequired={authStatus?.state === 'reconnect-required'}
            />
          ) : null}
          {!signedIn ? <OrcaSignInWaitNotice /> : null}

          {!sharingEnabled ? (
            <ArtifactSharingOffNotice
              teamBlocked={teamBlocked}
              signedIn={signedIn}
              onOpenSettings={openArtifactsSettings}
            />
          ) : null}

          {checkingLink ? (
            <div className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t(
                'auto.components.artifacts.ArtifactPublishButton.checkingLink',
                'Checking for an existing link…'
              )}
            </div>
          ) : lookupStatus === 'error' ? (
            <div className="space-y-2">
              <p className="text-xs leading-5 text-muted-foreground">
                {t(
                  'auto.components.artifacts.ArtifactPublishButton.checkFailed',
                  'Could not check for an existing link.'
                )}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                onClick={publishedLinkLookup.retry}
              >
                {t('auto.components.artifacts.ArtifactPublishButton.tryAgain', 'Try again')}
              </Button>
            </div>
          ) : held ? (
            <div className="space-y-2">
              <p className="text-xs leading-5 text-muted-foreground">{held.notice}</p>
              <Button
                type="button"
                size="sm"
                className="w-full"
                disabled={!signedIn || !sharingEnabled || busy}
                onClick={() => void publish()}
              >
                {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
                {t('auto.components.artifacts.ArtifactPublishButton.shareAnyway', 'Share anyway')}
              </Button>
            </div>
          ) : publishedLink ? (
            <ArtifactPublishedLinkPanel
              key={publishedLink}
              shareUrl={publishedLink}
              publishing={publishing}
              sharingEnabled={sharingEnabled}
              onUpdate={() => void publish()}
            />
          ) : (
            <Button
              type="button"
              size="sm"
              className="w-full"
              disabled={!signedIn || !sharingEnabled || busy}
              onClick={() => void publish()}
            >
              {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
              {publishing
                ? t('auto.components.artifacts.ArtifactPublishButton.sharing', 'Sharing…')
                : t(
                    'auto.components.artifacts.ArtifactPublishButton.sharePublicLink',
                    'Generate link'
                  )}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
