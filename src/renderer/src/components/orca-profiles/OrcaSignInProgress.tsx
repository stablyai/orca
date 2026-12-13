import { useEffect } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { registerSignInNotice } from '@/lib/orca-cloud/sign-in-notice-visibility'
import { Button } from '../ui/button'
import { OpenExternalSplitButton } from '../open-external/OpenExternalSplitButton'
import { mintFirstClickLink, signInLinkHint } from '../orca-sign-in-link'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../store/index'
import { appStoreActions } from '@/store/actions'

async function copySignInLink(link: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(link)
    toast.success(translate('auto.components.OrcaSignInProgress.copied', 'Sign-in link copied'), {
      description: signInLinkHint()
    })
  } catch (error) {
    console.warn('Could not copy the Orca sign-in link:', error)
    toast.error(
      translate('auto.components.OrcaSignInProgress.copyFailed', 'Could not copy the link.')
    )
  }
}

/**
 * Never disabled by a pending sign-in, so a closed or lost tab can't strand the user. While the
 * browser is out it reads "Reopen browser" and reopens the same sign-in link; otherwise a click
 * starts a sign-in, replacing any pending one (main cancels it).
 */
export function OrcaSignInButton({
  children,
  onConnected,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  onConnected?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const connect = appStoreActions.connectCurrentOrcaProfile
  const mountedRef = useMountedRef()
  const link = useAppStore((state) => state.orcaProfileSignInProgress?.link ?? null)
  const connectAndReport = (args?: { openBrowser?: boolean }): void => {
    void connect(args).then((result) => {
      if (mountedRef.current && result?.status === 'connected') {
        onConnected?.()
      }
    })
  }
  const onClick = (): void => {
    if (!link) {
      connectAndReport()
      return
    }
    void window.api.shell.openUrl(link).catch(() => connectAndReport())
  }
  if (link) {
    // The pending sign-in's link, for an incognito window or another browser profile.
    return (
      <OpenExternalSplitButton
        {...props}
        // The caller places the whole pair; the main half fills what the chevron leaves.
        groupClassName={props.className}
        className="flex-1"
        link={link}
        copyHint={signInLinkHint()}
        onClick={onClick}
      >
        {t('auto.components.OrcaSignInProgress.reopenBrowser', 'Reopen browser')}
        <ExternalLink aria-hidden />
      </OpenExternalSplitButton>
    )
  }
  // Copy link starts the same sign-in without opening the browser and
  // copies its link (the button then reads "Reopen browser" over that pending sign-in).
  return (
    <OpenExternalSplitButton
      {...props}
      groupClassName={props.className}
      className="flex-1"
      link={() => mintFirstClickLink(() => connectAndReport({ openBrowser: false }))}
      copyHint={signInLinkHint()}
      onClick={onClick}
    >
      {children}
    </OpenExternalSplitButton>
  )
}

export function OrcaSignInWaitNotice({
  className,
  cancelLabel
}: {
  className?: string
  cancelLabel?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const progress = useAppStore((state) => state.orcaProfileSignInProgress)
  const timedOut = useAppStore((state) => state.orcaProfileSignInEnd === 'timed-out')
  const signedIn = useAppStore((state) => state.orcaProfileAuthStatus?.state === 'connected')
  // While this is on screen a timeout is said here, not in a toast.
  useEffect(() => registerSignInNotice(), [])
  if (!progress) {
    if (!timedOut || signedIn) {
      return null
    }
    return (
      <p role="status" className={cn('text-xs text-muted-foreground', className)}>
        {t('auto.components.OrcaSignInProgress.didNotFinish', 'Sign-in didn’t finish. Try again.')}
      </p>
    )
  }
  const link = progress.link
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-0.5 text-xs text-muted-foreground',
        className
      )}
    >
      <Loader2 className="mr-1.5 size-3 motion-safe:animate-spin" aria-hidden />
      <span className="pr-2">
        {link
          ? t('auto.components.OrcaSignInProgress.waiting', 'Waiting for sign-in in your browser')
          : t('auto.components.OrcaSignInProgress.signingIn', 'Signing in…')}
      </span>
      {link ? (
        <>
          <span aria-hidden>·</span>
          <Button type="button" variant="link" size="xs" onClick={() => void copySignInLink(link)}>
            {t('auto.components.OrcaSignInProgress.copyLink', 'Copy sign-in link')}
          </Button>
        </>
      ) : null}
      <span aria-hidden>·</span>
      <Button
        type="button"
        variant="link"
        size="xs"
        onClick={() => void window.api.orcaProfiles.cancelSignIn().catch(() => {})}
      >
        {cancelLabel ?? t('auto.components.OrcaSignInProgress.cancel', 'Cancel')}
      </Button>
    </div>
  )
}
