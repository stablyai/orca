// The one way a bot surface asks for Topo sign-in before a Topo Cloud feature: a reason, Sign in that
// opens the browser right away, then the action the owner started carries on in the same place.
import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { TopoSignInWaitNotice } from '@/components/topo-profiles/TopoSignInProgress'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
<<<<<<< HEAD:src/renderer/src/components/bots/topo-cloud-sign-in.tsx
import { useTopoCloudSignedOut } from './topo-cloud-signed-out'
=======
import { useOrcaCloudSignedOut } from './orca-cloud-signed-out'
import { appStoreActions } from '@/store/actions'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/renderer/src/components/bots/orca-cloud-sign-in.tsx

/** Runs `work` with `busy` set true until it settles, however it ends. */
async function whileBusy(setBusy: (busy: boolean) => void, work: () => Promise<unknown>) {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

/** Signs in through the browser, then runs `onSignedIn`; busy from the click until both are done. */
function useSignInThen(
  onSignedIn?: () => unknown,
  onSignInStart?: (attempt: Promise<void>) => void
): { start: () => void; busy: boolean } {
<<<<<<< HEAD:src/renderer/src/components/bots/topo-cloud-sign-in.tsx
  const connect = useAppStore((state) => state.connectCurrentTopoProfile)
  const signingIn = useAppStore((state) => Boolean(state.topoProfileSignInProgress))
=======
  const connect = appStoreActions.connectCurrentOrcaProfile
  const signingIn = useAppStore((state) => Boolean(state.orcaProfileSignInProgress))
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/renderer/src/components/bots/orca-cloud-sign-in.tsx
  const [pending, setPending] = useState(false)
  const start = (): void => {
    const attempt = whileBusy(setPending, async () => {
      if ((await connect())?.status === 'connected') {
        await onSignedIn?.()
      }
    })
    onSignInStart?.(attempt)
  }
  return { start, busy: pending || signingIn }
}

function SignInButton({
  busy,
  onClick,
  children,
  disabled,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  busy: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button {...props} type="button" disabled={busy || disabled} onClick={onClick}>
      {busy ? (
        <>
          <Loader2 className="animate-spin" />
          {t('auto.components.TopoSignInProgress.signingIn', 'Signing in…')}
        </>
      ) : (
        (children ?? t('bots.cloudSignIn.signIn', 'Sign in'))
      )}
    </Button>
  )
}

/** Sign in, for a dialog that draws its own ask; `onSignedIn` carries on once signed in. */
export function TopoCloudSignInButton({
  onSignedIn,
  ...props
}: Omit<React.ComponentProps<typeof SignInButton>, 'onClick' | 'busy'> & {
  onSignedIn?: () => unknown
}): React.JSX.Element {
  const { start, busy } = useSignInThen(onSignedIn)
  return <SignInButton {...props} busy={busy} onClick={start} />
}

/** "<what> connects through Topo Cloud. Sign in to Topo to continue." */
export function topoCloudSignInReason(what: 'slack' | 'github' | 'linear' | 'discord'): string {
  switch (what) {
    case 'slack':
      return translate(
        'bots.cloudSignIn.slack',
        'Slack connects through Topo Cloud. Sign in to Topo to continue.'
      )
    case 'github':
      return translate(
        'bots.cloudSignIn.github',
        'GitHub connects through Topo Cloud. Sign in to Topo to continue.'
      )
    case 'linear':
      return translate(
        'bots.cloudSignIn.linear',
        'Linear connects through Topo Cloud. Sign in to Topo to continue.'
      )
    case 'discord':
      return translate(
        'bots.cloudSignIn.discord',
        'Discord connects through Topo Cloud. Sign in to Topo to continue.'
      )
  }
}

/** A dialog's whole body while it waits on sign-in: title, one line of why, Cancel then Sign in. */
export function TopoCloudSignInDialogBody({
  title,
  reason,
  onCancel,
  onSignedIn,
  onSignInStart,
  corner
}: {
  title: string
  reason: string
  onCancel: () => void
  /** Carries on with what the dialog was opened for; the dialog stays as it is until it settles. */
  onSignedIn?: () => unknown
  onSignInStart?: (attempt: Promise<void>) => void
  /** A button on the title's line, e.g. a setup's Minimize while it still follows something. */
  corner?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { start, busy } = useSignInThen(onSignedIn, onSignInStart)
  return (
    <>
      <DialogHeader>
        {corner ? (
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="min-w-0 flex-1">{title}</DialogTitle>
            {corner}
          </div>
        ) : (
          <DialogTitle>{title}</DialogTitle>
        )}
        <DialogDescription>{reason}</DialogDescription>
      </DialogHeader>
      <TopoSignInWaitNotice />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('bots.cloudSignIn.cancel', 'Cancel')}
        </Button>
        <SignInButton autoFocus busy={busy} onClick={start} />
      </DialogFooter>
    </>
  )
}

const unframed = (body: React.JSX.Element): React.ReactNode => body

/**
 * A setup dialog that needs Topo Cloud: signed out it asks first, and once signed in shows `children`,
 * which start their setup then. `resume` re-reads what the sign-in changed before they show.
 */
export function TopoCloudSignInGate({
  hostId,
  title,
  reason,
  onCancel,
  onSignInStart,
  resume,
  frame = unframed,
  corner,
  children
}: {
  hostId?: ExecutionHostId
  title: string
  reason: string
  onCancel: () => void
  onSignInStart?: (attempt: Promise<void>) => void
  resume?: () => Promise<unknown>
  /** The ask's button on the title's line (see TopoCloudSignInDialogBody). */
  corner?: React.ReactNode
  /** Wraps the ask, for a dialog whose `children` bring their own content frame. */
  frame?: (body: React.JSX.Element) => React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const needsSignIn = useTopoCloudSignedOut(hostId)
  const [resuming, setResuming] = useState(false)
  if (!needsSignIn && !resuming) {
    return <>{children}</>
  }
  return (
    <>
      {frame(
        <TopoCloudSignInDialogBody
          title={title}
          reason={reason}
          onCancel={onCancel}
          onSignedIn={() => whileBusy(setResuming, async () => resume?.())}
          onSignInStart={onSignInStart}
          corner={corner}
        />
      )}
    </>
  )
}

/** An inline place's ask: one short phrase and Sign in on the surface's own row; `link` reads as a
 *  quiet hint, ending on Sign in. */
export function TopoCloudSignInLine({
  text,
  onSignedIn,
  link = false,
  className
}: {
  text: string
  onSignedIn?: () => unknown
  link?: boolean
  className?: string
}): React.JSX.Element {
  const { start, busy } = useSignInThen(onSignedIn)
  const waiting = useAppStore((state) => Boolean(state.topoProfileSignInProgress?.link))
  if (waiting) {
    return <TopoSignInWaitNotice className={className} />
  }
  return (
    <div
      role="status"
      className={cn('flex items-center gap-2 text-xs text-muted-foreground', className)}
    >
      {link ? (
        <p className="min-w-0 flex-1">
          {text}
          <span aria-hidden> · </span>
          <SignInButton variant="link" size="inlineText" busy={busy} onClick={start} />
        </p>
      ) : (
        <>
          <p className="min-w-0 flex-1">{text}</p>
          <SignInButton variant="outline" size="xs" busy={busy} onClick={start} />
        </>
      )}
    </div>
  )
}

/** How a connector row reads while this computer is signed out of Topo. */
export function signedOutConnectorFace(): {
  description: string
  status: { label: string; tone: 'neutral' }
} {
  return {
    description: translate('bots.cloudSignIn.paused', 'Paused while signed out'),
    status: { label: translate('bots.cloudSignIn.needsSignIn', 'Needs sign-in'), tone: 'neutral' }
  }
}
