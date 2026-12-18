import { useEffect, useRef, useState, type RefObject } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/orca-profiles/orca-cloud-team-policy'
import { ArtifactPublishContent, type PublishedLinkLookup } from './ArtifactPublishContent'
import { getPublishedArtifactLink } from './artifact-published-link-client'
import {
  publishArtifactFromSurface,
  type ArtifactRequestSource,
  type PreparedArtifactRequest
} from './artifact-publish-flow'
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
  const [lookupRevision, setLookupRevision] = useState(0)
  const [linkLookup, setLinkLookup] = useState<PublishedLinkLookup | null>(null)
  const lookupSequence = useRef(0)
  const popoverContentRef = useRef<HTMLDivElement>(null)
  const dismissedByExternalFocusRef = useRef(false)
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
  const currentLookup = linkLookup?.key === lookupKey ? linkLookup : null
  // A read whose notice the sharer has to see before it goes out.
  const [heldFor, setHeldFor] = useState<{
    key: string
    prepared: PreparedArtifactRequest
  } | null>(null)
  // A review belongs to one source and account.
  const held = heldFor?.key === lookupKey && open ? heldFor.prepared : null
  const setHeld = (prepared: PreparedArtifactRequest | null): void => {
    setHeldFor(prepared && lookupKey ? { key: lookupKey, prepared } : null)
  }
  const recovered = useRef<{ key: string; slug: string; shareUrl: string } | null>(null)
  const busy = publishing
  const blocked = disabled || busy

  useEffect(() => {
    const sequence = ++lookupSequence.current
    if (!open || !lookupKey) {
      setLinkLookup(null)
      return
    }
    setLinkLookup({ key: lookupKey, status: 'loading', shareUrl: null })
    void getPublishedArtifactLink(sourceKey)
      .then((shareUrl) => {
        if (lookupSequence.current === sequence) {
          // Reopening after a competing share requires an explicit refresh of the replacement.
          if (recovered.current?.key === lookupKey && recovered.current.shareUrl !== shareUrl) {
            recovered.current = null
            setLinkLookup({ key: lookupKey, status: 'error', shareUrl: null })
            return
          }
          setLinkLookup({ key: lookupKey, status: 'loaded', shareUrl })
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to check published artifact link:', error)
        if (lookupSequence.current === sequence) {
          setLinkLookup({ key: lookupKey, status: 'error', shareUrl: null })
        }
      })
    return () => {
      lookupSequence.current += 1
    }
  }, [lookupKey, lookupRevision, open, sourceKey])

  // Why: out-of-process <webview> and <iframe> clicks bypass Radix's document pointerdown outside-dismiss.
  useEffect(() => {
    if (!open || busy) {
      return
    }
    dismissedByExternalFocusRef.current = false
    const isEmbeddedPageElement = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement && (target.tagName === 'WEBVIEW' || target.tagName === 'IFRAME')
    const dismiss = (): void => {
      dismissedByExternalFocusRef.current = true
      setOpen(false)
    }
    const handleWindowBlur = (): void => {
      if (isEmbeddedPageElement(document.activeElement)) {
        dismiss()
      }
    }
    const handleFocusIn = (event: FocusEvent): void => {
      if (isEmbeddedPageElement(event.target)) {
        dismiss()
      }
    }
    window.addEventListener('blur', handleWindowBlur)
    document.addEventListener('focusin', handleFocusIn, true)
    return () => {
      window.removeEventListener('blur', handleWindowBlur)
      document.removeEventListener('focusin', handleFocusIn, true)
    }
  }, [busy, open, setOpen])

  const publish = async (base = '', choice?: 'recover' | 'discard'): Promise<void> => {
    if (blocked || !signedIn || !sharingEnabled) {
      return
    }
    setPublishing(true)
    try {
      const confirmed = held
      const recoveredSlug = confirmed
        ? confirmed.request.recoveredSlug
        : recovered.current?.key === lookupKey
          ? recovered.current.slug
          : undefined
      const recovery =
        recoveredSlug === undefined
          ? undefined
          : {
              slug: recoveredSlug,
              onStale: () => {
                recovered.current = null
                setLinkLookup(null)
                setLookupRevision((current) => current + 1)
              }
            }
      setHeld(null)
      const prepare = async () => {
        if (!confirmed) {
          return createRequest()
        }
        const token = confirmed.recoveryConfirmation
        if (token && choice === 'recover') {
          return { ...confirmed.request, recoverPendingCreate: token }
        }
        if (token && choice === 'discard') {
          return { ...confirmed.request, discardPendingCreate: token }
        }
        if (token) {
          return confirmed
        }
        const applyBase = confirmed.assetReview?.applyBase
        return applyBase && base ? applyBase(base) : confirmed.request
      }
      const result = await publishArtifactFromSurface(prepare, setHeld, recovery)
      if (result && lookupKey) {
        const { shareUrl, artifact } = result.item
        recovered.current =
          choice === 'recover' ? { key: lookupKey, slug: artifact.slug, shareUrl } : null
        setLinkLookup({ key: lookupKey, status: 'loaded', shareUrl })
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
          if (event.defaultPrevented || !anchorRef) {
            return
          }
          event.preventDefault()
          anchorRef.current?.focus({ preventScroll: true })
        }}
      >
        <ArtifactPublishContent
          authStatus={authStatus}
          teamBlocked={teamBlocked}
          sharingEnabled={sharingEnabled}
          publishing={publishing}
          currentLookup={currentLookup}
          held={held}
          onRetry={() => setLookupRevision((current) => current + 1)}
          onPublish={(base, choice) => void publish(base, choice)}
          openArtifactsSettings={openArtifactsSettings}
        />
      </PopoverContent>
    </Popover>
  )
}
