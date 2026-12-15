import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../store/index'
import { appStoreActions } from '@/store/actions'

async function copySignInLink(link: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(link)
    toast.success(translate('auto.components.TopoSignInProgress.copied', 'Sign-in link copied'))
  } catch (error) {
    console.warn('Could not copy the Topo sign-in link:', error)
    toast.error(
      translate('auto.components.TopoSignInProgress.copyFailed', 'Could not copy the link.')
    )
  }
}

export function TopoSignInButton({
  children,
  disabled,
  onConnected,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  onConnected?: () => void
}): React.JSX.Element {
  const t = useTranslate()
<<<<<<< HEAD:src/renderer/src/components/topo-profiles/TopoSignInProgress.tsx
  const connect = useAppStore((state) => state.connectCurrentTopoProfile)
  const signingIn = useAppStore((state) => Boolean(state.topoProfileSignInProgress))
=======
  const connect = appStoreActions.connectCurrentOrcaProfile
  const signingIn = useAppStore((state) => Boolean(state.orcaProfileSignInProgress))
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/renderer/src/components/orca-profiles/OrcaSignInProgress.tsx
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
          {t('auto.components.TopoSignInProgress.signingIn', 'Signing in…')}
        </>
      ) : (
        children
      )}
    </Button>
  )
}

export function TopoSignInWaitNotice({
  className,
  cancelLabel
}: {
  className?: string
  cancelLabel?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const link = useAppStore((state) => state.topoProfileSignInProgress?.link)
  if (!link) {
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
        {t('auto.components.TopoSignInProgress.waiting', 'Waiting for sign-in in your browser')}
      </span>
      <span aria-hidden>·</span>
      <Button type="button" variant="link" size="xs" onClick={() => void copySignInLink(link)}>
        {t('auto.components.TopoSignInProgress.copyLink', 'Copy sign-in link')}
      </Button>
      <span aria-hidden>·</span>
      <Button
        type="button"
        variant="link"
        size="xs"
        onClick={() => void window.api.topoProfiles.cancelSignIn().catch(() => {})}
      >
        {cancelLabel ?? t('auto.components.TopoSignInProgress.cancel', 'Cancel')}
      </Button>
    </div>
  )
}
