import { useEffect, useRef, useState, type RefObject } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { ArtifactPublishedLinkPanel } from './ArtifactPublishedLinkPanel'
import { ArtifactSharingOffNotice } from './ArtifactSharingOffNotice'
import { ArtifactSharePrompt } from './ArtifactSharePrompt'
import { useArtifactLinkCopy } from './use-artifact-link-copy'
import { useDismissOnEmbeddedPageFocus } from './use-dismiss-on-embedded-page-focus'
import { usePublishedArtifactLink } from './use-published-artifact-link'
import {
  publishArtifactFromSurface,
  stopSharingArtifact,
  type ArtifactRequestSource,
  type PublishedArtifact,
  type PreparedArtifactRequest
} from './artifact-publish-flow'
import { OrcaSignInWaitNotice } from '../orca-profiles/OrcaSignInProgress'
import { appStoreActions } from '@/store/actions'

type ArtifactPublishButtonProps = {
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
)

/** Keyed by source: a header reused across tabs must not carry one file's share into another's. */
export function ArtifactPublishButton(props: ArtifactPublishButtonProps): React.JSX.Element {
  return <ArtifactShareControl key={props.sourceKey} {...props} />
}

function ArtifactShareControl({
  sourceKey,
  createRequest,
  className,
  variant = 'ghost',
  size = 'icon-sm',
  disabled,
  anchorRef,
  open: controlledOpen,
  onOpenChange
}: ArtifactPublishButtonProps): React.JSX.Element {
  const t = useTranslate()
  const [ownOpen, setOwnOpen] = useState(false)
  const open = controlledOpen ?? ownOpen
  const setOpen = onOpenChange ?? setOwnOpen
  // Closing abandons a share until its upload starts; from then on the popover stays to show the link.
  const [sharing, setSharing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [lastShare, setLastShare] = useState<PublishedArtifact | null>(null)
  const [stopping, setStopping] = useState(false)
  // A read whose notice the sharer has to see before it goes out.
  const [held, setHeld] = useState<PreparedArtifactRequest | null>(null)
  const shareVisit = useRef(0)
  useEffect(() => {
    if (!open) {
      return
    }
    // Only leaving ends a visit: the click that opens the popover also starts the share.
    return () => {
      shareVisit.current += 1
      setSharing(false)
      setUploading(false)
      setStopping(false)
      setLastShare(null)
      setHeld(null)
    }
  }, [open])
  const popoverContentRef = useRef<HTMLDivElement>(null)
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const settings = useAppStoreKey('settings')
  const signedIn = authStatus?.state === 'connected'
  const signingIn = useAppStoreKey('orcaProfileSignInProgress', Boolean)
  const signInUnavailable = authStatus?.configured === false && !signedIn
  const teamBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
  const sharingEnabled = !teamBlocked && settings?.artifactSharingEnabled === true
  // A web client cannot grant this; only its host's Settings can.
  const canTurnOnSharing =
    !teamBlocked && !sharingEnabled && settings !== null && !isWebClientLocation()
  const sharingAllowed = sharingEnabled || canTurnOnSharing
  const canShare = sharingAllowed && (signedIn || authStatus?.configured === true)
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
  const { copied, copyLink, markCopied } = useArtifactLinkCopy()

  const publishedLinkLookup = usePublishedArtifactLink({ sourceKey, lookupKey, open })
  const { status: lookupStatus, shareUrl: publishedLink } = publishedLinkLookup
  const checkingLink = signedIn && lookupStatus !== 'loaded' && lookupStatus !== 'error'
  const dismissedByExternalFocusRef = useDismissOnEmbeddedPageFocus(open && !uploading, setOpen)

  const publish = async (): Promise<void> => {
    if (disabled || sharing || !canShare) {
      return
    }
    const visit = shareVisit.current
    const isAbandoned = (): boolean => shareVisit.current !== visit
    const confirmed = held
    setHeld(null)
    setLastShare(null)
    setSharing(true)
    // The button that started this may be about to go away.
    popoverContentRef.current?.focus({ preventScroll: true })
    try {
      const published = await publishArtifactFromSurface(
        confirmed ? async () => confirmed.request : createRequest,
        {
          ...(confirmed ? {} : { hold: setHeld }),
          turnOnSharing: canTurnOnSharing,
          isAbandoned,
          onUploadingChange: (next) => {
            if (!isAbandoned()) {
              setUploading(next)
            }
          }
        }
      )
      if (published && !isAbandoned()) {
        publishedLinkLookup.recordPublished(published.shareUrl)
        setLastShare(published)
        if (published.copied) {
          markCopied()
        }
      }
    } finally {
      if (!isAbandoned()) {
        setSharing(false)
        setUploading(false)
      }
    }
  }

  const justShared = lastShare && lastShare.shareUrl === publishedLink ? lastShare : null
  const stopSharing = async (slug: string): Promise<void> => {
    const visit = shareVisit.current
    setStopping(true)
    const stopped = await stopSharingArtifact(slug)
    if (shareVisit.current !== visit) {
      return
    }
    setStopping(false)
    if (stopped) {
      setOpen(false)
    }
  }

  const openArtifactsSettings = (): void => {
    setOpen(false)
    openSettingsTarget({ pane: 'artifacts', repoId: null })
    openSettingsPage()
  }

  // Setup steps still get explained first; after that the icon itself is the share button.
  const sharesOnClick = signedIn && sharingEnabled
  const label = sharesOnClick
    ? t(
        'auto.components.artifacts.ArtifactPublishButton.shareAndCopy',
        'Share as artifact and copy public link'
      )
    : t('auto.components.artifacts.ArtifactPublishButton.a4a49da6af', 'Share as artifact')
  const sharePrompt = (
    <ArtifactSharePrompt
      notice={held?.notice ?? null}
      signedIn={signedIn}
      signInUnavailable={signInUnavailable}
      turnsOnSharing={canTurnOnSharing}
      sharing={sharing}
      disabled={disabled === true || !canShare}
      onShare={() => void publish()}
    />
  )
  const linkPanel = (
    <ArtifactPublishedLinkPanel
      shareUrl={publishedLink}
      justShared={justShared}
      copied={copied}
      busy={sharing || stopping}
      publishing={sharing}
      onStop={
        justShared?.change === 'created' ? () => void stopSharing(justShared.slug) : undefined
      }
      onCopy={() => publishedLink && void copyLink(publishedLink)}
      onUpdate={sharingEnabled && !justShared ? () => void publish() : undefined}
      onManage={() => {
        setOpen(false)
        appStoreActions.openArtifactsPage()
      }}
    />
  )
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!uploading) {
          setOpen(nextOpen)
          if (nextOpen && sharesOnClick) {
            void publish()
          }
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
                disabled={disabled || uploading}
                aria-label={label}
              >
                {uploading ? <Loader2 className="animate-spin" /> : <Share2 />}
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
        aria-label={label}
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
        {sharing && !signingIn && (uploading || sharesOnClick) ? (
          linkPanel
        ) : sharing ? (
          sharePrompt
        ) : checkingLink ? (
          <div className="flex items-center justify-center gap-2 p-6 text-xs text-muted-foreground transition-opacity delay-200 duration-0 starting:opacity-0">
            <Loader2 className="size-3.5 animate-spin" />
            {t(
              'auto.components.artifacts.ArtifactPublishButton.checkingLink',
              'Checking for an existing link…'
            )}
          </div>
        ) : lookupStatus === 'error' ? (
          <div className="space-y-3 p-4">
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
        ) : publishedLink && !held ? (
          linkPanel
        ) : sharingAllowed ? (
          sharePrompt
        ) : null}
        {!sharingAllowed || (publishedLink && !sharingEnabled && !sharing) ? (
          <div className={cn('p-4', publishedLink && 'border-t border-border/60')}>
            <ArtifactSharingOffNotice
              teamBlocked={teamBlocked}
              onOpenSettings={openArtifactsSettings}
            />
          </div>
        ) : null}
        <OrcaSignInWaitNotice className="px-4 pb-3" />
      </PopoverContent>
    </Popover>
  )
}
