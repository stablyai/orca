import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../store/index'

async function copySignInLink(link: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(link)
    toast.success(translate('auto.components.OrcaSignInProgress.copied', 'Sign-in link copied'))
  } catch (error) {
    console.warn('Could not copy the Orca sign-in link:', error)
    toast.error(
      translate('auto.components.OrcaSignInProgress.copyFailed', 'Could not copy the link.')
    )
  }
}

export function OrcaSignInButton({
  children,
  disabled,
  onConnected,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  onConnected?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const connect = useAppStore((state) => state.connectCurrentOrcaProfile)
  const signingIn = useAppStore((state) => Boolean(state.orcaProfileSignInProgress))
  const mountedRef = useMountedRef()
  return (
    <Button
      {...props}
      type="button"
      disabled={disabled || signingIn}
      onClick={() => {
        void connect().then((result) => {
          if (mountedRef.current && result?.status === 'connected') {
            onConnected?.()
          }
        })
      }}
    >
      {signingIn ? (
        <>
          <Loader2 className="animate-spin" />
          {t('auto.components.OrcaSignInProgress.signingIn', 'Signing in…')}
        </>
      ) : (
        children
      )}
    </Button>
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
  const link = useAppStore((state) => state.orcaProfileSignInProgress?.link)
  const provider = useAppStore((state) => state.orcaProfileSignInProgress?.provider)
  const userCode = useAppStore((state) => state.orcaProfileSignInProgress?.userCode)
  if (!link && !userCode) {
    return null
  }
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-0.5 text-xs text-muted-foreground',
        className
      )}
    >
      <span className="pr-2">
        {provider === 'kt-identity'
          ? t(
              'auto.components.OrcaSignInProgress.confirmTelegram',
              'Confirm this device in Telegram'
            )
          : t('auto.components.OrcaSignInProgress.waiting', 'Waiting for sign-in in your browser')}
      </span>
      {userCode ? (
        <span className="pr-2 font-mono text-foreground">
          {t('auto.components.OrcaSignInProgress.userCode', 'Code: {{code}}', { code: userCode })}
        </span>
      ) : null}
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
