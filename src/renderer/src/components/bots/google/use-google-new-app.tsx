import React, { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { GOOGLE_SETUP_NEW_APP_RUNTIME_CAPABILITY } from '../../../../../shared/google/google-connect-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { useGoogleHostLabel } from './use-google-host-label'
import type { useGoogleSignIn } from './use-google-sign-in'

/** An older paired server can't start a new-app setup: its start drops the flag or refuses the call. */
async function supportsGoogleNewApp(target: RuntimeClientTarget): Promise<boolean> {
  return (
    target.kind === 'local' ||
    runtimeEnvironmentSupportsCapability(
      target.environmentId,
      GOOGLE_SETUP_NEW_APP_RUNTIME_CAPABILITY
    )
  )
}

/** Set up a new Google app on `target`'s host: this surface's sign-in stops and `start` runs, or, on
 *  a paired server too old to make one, an update notice shows instead. */
export function useGoogleNewApp(
  target: RuntimeClientTarget,
  signIn: Pick<ReturnType<typeof useGoogleSignIn>, 'cancel'>,
  start: () => void
): { newApp: () => void; updateNotice: React.ReactNode } {
  const t = useTranslate()
  const host = useGoogleHostLabel(target)
  const targetKey = target.kind === 'local' ? 'local' : target.environmentId
  const requestIdRef = useRef(0)
  const [notice, setNotice] = useState<
    { kind: 'update' } | { kind: 'error'; message: string } | null
  >(null)
  useEffect(() => {
    requestIdRef.current += 1
    setNotice(null)
    return () => {
      requestIdRef.current += 1
    }
  }, [targetKey])
  const newApp = (): void => {
    const requestId = ++requestIdRef.current
    setNotice(null)
    void supportsGoogleNewApp(target).then(
      (supported) => {
        if (requestIdRef.current !== requestId) {
          return
        }
        if (!supported) {
          setNotice({ kind: 'update' })
          return
        }
        signIn.cancel()
        start()
      },
      (error: unknown) => {
        if (requestIdRef.current !== requestId) {
          return
        }
        const message =
          errorMessage(error).trim() ||
          t(
            'bots.groups.attachmentsHostUnreachable',
            "Can't reach {{host}}. Check that it's online and connected, then try again.",
            { host }
          )
        setNotice({ kind: 'error', message })
      }
    )
  }
  return {
    newApp,
    updateNotice:
      notice?.kind === 'update' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.google.updateToSetUpNewApp',
            'Update Orca on {{host}} to set up a new Google app.',
            {
              host
            }
          )}
        </p>
      ) : notice?.kind === 'error' ? (
        <p role="alert" className="text-xs text-destructive">
          {notice.message}
        </p>
      ) : null
  }
}
