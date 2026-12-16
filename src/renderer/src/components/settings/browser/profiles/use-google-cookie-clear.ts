import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY } from '../../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { useConfirmationDialog } from '../../../dismiss/confirmation/confirmation-dialog-context'
import {
  captureGoogleCookieClearTarget,
  confirmAndClearGoogleCookies
} from '@/lib/browser/cookies/browser-google-cookie-clear'
import { useTranslate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import {
  getRuntimeEnvironmentRevision,
  listedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

export function useGoogleCookieClear(hostId: ExecutionHostId, profileId: string, label?: string) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const lifetime = useRef({ alive: false })
  const generation = useRef(0)
  useEffect(() => {
    const token = { alive: true }
    lifetime.current = token
    return () => {
      token.alive = false
    }
  }, [])
  const parsedHost = parseExecutionHostId(hostId)
  const environmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const pairedId = environmentId && pairingEnvironmentId(environmentId)
  const revision = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) => {
    const environment = runtimeEnvironments.find((entry) => entry.id === pairedId)
    return pairedId ? listedRuntimeEnvironmentRevision(environment, pairedId) : undefined
  })
  const supported = useRuntimeHostStatusSelector(
    environmentId,
    (entry) =>
      entry?.status?.capabilities?.includes(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY) === true
  )
  const [available, setAvailable] = useState<boolean | undefined>()
  useEffect(() => {
    let disposed = false
    const probe = () => {
      const request = ++generation.current
      setAvailable(undefined)
      void captureGoogleCookieClearTarget(hostId, profileId, label, false, revision)
        .catch(() => ({ available: false }))
        .then((next) => {
          if (!disposed && generation.current === request) {
            setAvailable(next.available)
          }
        })
    }
    const unsubscribe = window.api.browser.onSessionProfilesChanged(probe)
    probe()
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [hostId, profileId, label, revision, supported])

  const onClick = async (): Promise<void> => {
    if (running.current) {
      return
    }
    const token = lifetime.current
    const request = generation.current
    let dialogOpened = false
    running.current = true
    setBusy(true)
    await captureGoogleCookieClearTarget(hostId, profileId, label, true, revision)
      .then(async (captured) => {
        if (!token.alive) {
          return
        }
        if (!captured.available) {
          if (generation.current === request) {
            generation.current++
            setAvailable(false)
          }
          return
        }
        if (!captured.target) {
          throw new Error('Google cookie target unavailable')
        }
        await confirmAndClearGoogleCookies(captured.target, async (options) => {
          dialogOpened = true
          const accepted = await confirm(options)
          if (accepted && pairedId && getRuntimeEnvironmentRevision(pairedId) !== revision) {
            throw new Error('Google cookie destination changed')
          }
          return accepted
        })
      })
      .catch(() => {
        if (!token.alive && !dialogOpened) {
          return
        }
        toast.error(
          t(
            'browser.googleCookieClear.unverified',
            "Couldn't check Google cookies in {{profile}}. Try again.",
            {
              profile: translateBrowserSessionProfileLabel(
                label || (profileId === 'default' ? 'Default' : 'Browser profile'),
                profileId
              )
            }
          )
        )
      })
      .finally(() => {
        running.current = false
        if (token.alive) {
          setBusy(false)
        }
      })
  }
  return { available, busy, onClick }
}
