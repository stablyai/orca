import { useInlineSuccess } from '@/hooks/use-inline-success'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { XiaomiMimoCredentialsStatus } from '../../../../../../shared/agent-accounts/usage-credentials/xiaomi-mimo-credentials-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  callXiaomiMimoCredentials,
  UsageCredentialsHostOutdatedError
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'
import { appStoreActions } from '@/store/actions'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

type XiaomiMimoCredentialUpdateOutcome =
  | { ok: true; status: XiaomiMimoCredentialsStatus }
  | { ok: false; hostOnly: true }
  | { ok: false; hostOnly?: false; error: unknown }

async function executeXiaomiMimoCredentialUpdate(
  owner: RuntimeClientTarget,
  action: 'save' | 'clear',
  cookieDraft: string
): Promise<XiaomiMimoCredentialUpdateOutcome> {
  try {
    const next =
      action === 'save'
        ? await callXiaomiMimoCredentials(owner, 'saveCookie', cookieDraft.trim())
        : await callXiaomiMimoCredentials(owner, 'clearCookie')
    if (!next || typeof next.cookieConfigured !== 'boolean') {
      return { ok: false, hostOnly: true }
    }
    if (action === 'save' && !next.cookieConfigured) {
      return { ok: false, error: null }
    }
    return { ok: true, status: next }
  } catch (error) {
    return { ok: false, error }
  }
}

function xiaomiMimoCredentialFailureDetail(
  outcome: Exclude<XiaomiMimoCredentialUpdateOutcome, { ok: true }>,
  t: Translate
): string | undefined {
  if (outcome.hostOnly) {
    return t(
      'accounts.xiaomiMimo.hostOnly',
      'Change the MiMo session cookie in the desktop app on the computer running Orca.'
    )
  }
  if (outcome.error == null) {
    return undefined
  }
  return outcome.error instanceof Error
    ? displayIpcErrorMessage(outcome.error.message, t)
    : String(outcome.error)
}

/** Key by owner so switching MiMo credential hosts resets drafts. */
export function useXiaomiMimoCredentials(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const t = useTranslate()
  const saved = useInlineSuccess()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [status, setStatus] = useState<XiaomiMimoCredentialsStatus | null>(null)
  const [access, setAccess] = useState<UsageCredentialAccess>(
    owner.kind === 'local' ? 'ready' : 'checking'
  )
  const [cookieDraft, setCookieDraft] = useState('')
  const [credentialBusy, setCredentialBusy] = useState(false)
  const readGeneration = useRef(0)
  const mutationPending = useRef(false)

  const ownerEnvironmentId = owner.kind === 'environment' ? owner.environmentId : null

  useEffect(() => {
    if (mutationPending.current) {
      return
    }
    const request = ++readGeneration.current
    const readTarget: RuntimeClientTarget = ownerEnvironmentId
      ? { kind: 'environment', environmentId: ownerEnvironmentId }
      : LOCAL_OWNER
    void callXiaomiMimoCredentials(readTarget, 'getStatus').then(
      (next) => {
        if (request === readGeneration.current) {
          setStatus(next)
          setAccess('ready')
        }
      },
      (error: unknown) => {
        if (request === readGeneration.current) {
          setStatus(null)
          // Local storage stays writable even when its status read fails.
          setAccess(ownerEnvironmentId ? usageCredentialAccessAfterError(error) : 'ready')
        }
      }
    )
    return () => {
      readGeneration.current += 1
    }
  }, [updatedAt, credentialBusy, ownerEnvironmentId])

  const updateCredential = async (action: 'save' | 'clear'): Promise<void> => {
    if (mutationPending.current) {
      return
    }
    readGeneration.current += 1
    mutationPending.current = true
    saved.clear()
    setCredentialBusy(true)
    const outcome = await executeXiaomiMimoCredentialUpdate(owner, action, cookieDraft)
    mutationPending.current = false
    setCredentialBusy(false)
    if (outcome.ok) {
      setStatus(outcome.status)
      setCookieDraft('')
      recordFeatureInteraction('usage-tracking')
      if (action === 'save') {
        saved.confirm(t('accounts.xiaomiMimo.cookieSaved', 'MiMo session cookie saved.'))
      }
      return
    }
    if (!outcome.hostOnly && outcome.error instanceof UsageCredentialsHostOutdatedError) {
      setAccess('outdated')
    }
    toast.error(t('accounts.xiaomiMimo.cookieSaveFailed', 'MiMo session cookie update failed.'), {
      description: xiaomiMimoCredentialFailureDetail(outcome, t)
    })
  }

  return {
    status,
    access,
    cookieDraft,
    saved,
    setCookieDraft,
    credentialBusy,
    cookieConfigured: status?.cookieConfigured === true,
    cookieProtection: status?.cookieProtection ?? null,
    // Older hosts omit this capability; only explicit false forbids session cookies.
    sessionCookieSupported: status?.sessionCookieSupported !== false,
    cookieUnreadable: status?.cookieUnreadable,
    saveCookie: () => updateCredential('save'),
    clearCookie: () => updateCredential('clear')
  }
}
