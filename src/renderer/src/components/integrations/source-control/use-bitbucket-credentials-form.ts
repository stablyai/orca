import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useSubmitAttempt } from '@/components/ui/field-error'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { bitbucketConnectErrorText } from '@/lib/source-control/remote/bitbucket-connect-error-copy'
import { bitbucketConnect } from '@/runtime/source-control/bitbucket/runtime-bitbucket-credentials-client'
import type {
  BitbucketAuthMode,
  BitbucketConnectArgs,
  BitbucketConnectResult
} from '#shared/bitbucket/bitbucket-credentials'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

type ConnectState = 'idle' | 'connecting' | 'error'

export type BitbucketCredentialsFormOptions = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Latest stored metadata, used to prefill the non-secret fields when editing. */
  initialAuthMode?: BitbucketAuthMode | null
  initialEmail?: string | null
  initialBaseUrl?: string | null
  /** Env vars win over stored credentials, so saving here would have no effect. */
  environmentManaged: boolean
  /** The host the card shows; secrets go only there, never to another host. */
  target: RuntimeClientTarget
  connect?: (args: BitbucketConnectArgs) => Promise<BitbucketConnectResult>
  onConnected?: () => void
}

/** What the credentials dialog holds while it is open, and the one call that saves it. */
export function useBitbucketCredentialsForm({
  open,
  onOpenChange,
  initialAuthMode,
  initialEmail,
  initialBaseUrl,
  environmentManaged,
  target,
  connect,
  onConnected
}: BitbucketCredentialsFormOptions) {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [authMode, setAuthMode] = useState<BitbucketAuthMode>('basic')
  const [email, setEmail] = useState('')
  const [apiToken, setApiToken] = useState('')
  const [accessToken, setAccessToken] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [connectState, setConnectState] = useState<ConnectState>('idle')
  const [connectError, setConnectError] = useState<string | null>(null)
  // Capture opening values for dirty checks; status refreshes may replace seed props mid-edit.
  const baselineRef = useRef({ email: '', baseUrl: '' })

  // Reseed stored metadata on each opening; secrets always start empty because main never returns them.
  // Why an event: keyed on `open` alone, so a status refresh mid-edit must not overwrite typing.
  const seedFromStoredMetadata = useEffectEvent(() => {
    const seedEmail = initialEmail ?? ''
    const seedBaseUrl = initialBaseUrl ?? ''
    baselineRef.current = { email: seedEmail, baseUrl: seedBaseUrl }
    setAuthMode(initialAuthMode ?? 'basic')
    setEmail(seedEmail)
    setBaseUrl(seedBaseUrl)
    setApiToken('')
    setAccessToken('')
    setConnectState('idle')
    setConnectError(null)
  })
  useLayoutEffect(() => {
    if (open) {
      seedFromStoredMetadata()
    }
  }, [open])

  const connecting = connectState === 'connecting'
  const isTokenMode = authMode === 'token'
  const hasRequiredFields = isTokenMode
    ? Boolean(accessToken.trim())
    : Boolean(email.trim()) && Boolean(apiToken.trim())
  const [attempted, setAttempted] = useSubmitAttempt(open)
  const canSubmit = !environmentManaged && !connecting && hasRequiredFields

  const clearErrorOnEdit = (): void => {
    if (connectState === 'error') {
      setConnectState('idle')
      setConnectError(null)
    }
  }

  const changeAuthMode = (value: string): void => {
    if (!value || connecting) {
      return
    }
    setAuthMode(value as BitbucketAuthMode)
    // Drop secrets on mode changes so API tokens cannot be submitted as access tokens or vice versa.
    setApiToken('')
    setAccessToken('')
    clearErrorOnEdit()
  }

  // Guard accidental backdrop discard using only submitted-mode fields; Escape/Cancel/close remain explicit exits.
  const isDraftDirty = (): boolean =>
    baseUrl !== baselineRef.current.baseUrl ||
    (isTokenMode ? accessToken !== '' : email !== baselineRef.current.email || apiToken !== '')

  const submit = async (): Promise<void> => {
    setAttempted(true)
    if (!canSubmit) {
      return
    }
    setConnectState('connecting')
    setConnectError(null)
    try {
      const save = connect ?? ((args: BitbucketConnectArgs) => bitbucketConnect(target, args))
      const result = await save({
        authMode,
        accessToken: isTokenMode ? accessToken.trim() : null,
        email: isTokenMode ? null : email.trim(),
        apiToken: isTokenMode ? null : apiToken.trim(),
        baseUrl: baseUrl.trim() || null
      })
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setApiToken('')
        setAccessToken('')
        setConnectState('idle')
        onOpenChange(false)
        onConnected?.()
        return
      }
      setConnectState('error')
      setConnectError(bitbucketConnectErrorText(result))
    } catch (error) {
      if (mountedRef.current) {
        setConnectState('error')
        setConnectError(
          error instanceof Error
            ? error.message
            : t(
                'auto.components.settings.bitbucket.credentials.dialog.connectFailed',
                'Connection failed'
              )
        )
      }
    }
  }

  return {
    authMode,
    isTokenMode,
    changeAuthMode,
    email,
    changeEmail: (next: string): void => {
      setEmail(next)
      clearErrorOnEdit()
    },
    apiToken,
    changeApiToken: (next: string): void => {
      setApiToken(next)
      clearErrorOnEdit()
    },
    accessToken,
    changeAccessToken: (next: string): void => {
      setAccessToken(next)
      clearErrorOnEdit()
    },
    baseUrl,
    changeBaseUrl: (next: string): void => {
      setBaseUrl(next)
      clearErrorOnEdit()
    },
    attempted,
    connecting,
    failed: connectState === 'error',
    connectError,
    isDraftDirty,
    submit
  }
}
