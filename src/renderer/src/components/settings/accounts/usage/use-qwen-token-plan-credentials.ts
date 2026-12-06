import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../../store/index'
import type { QwenTokenPlanCredentialsStatus } from '../../../../../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  callQwenTokenPlanCredentials,
  UsageCredentialsHostOutdatedError
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

async function executeQwenTokenPlanCredentialUpdate(
  owner: RuntimeClientTarget,
  action: 'save' | 'clear',
  cookieDraft: string
): Promise<{ ok: true; status: QwenTokenPlanCredentialsStatus } | { ok: false; error: unknown }> {
  try {
    const next =
      action === 'save'
        ? await callQwenTokenPlanCredentials(owner, 'saveCookie', cookieDraft.trim())
        : await callQwenTokenPlanCredentials(owner, 'clearCookie')
    if (!next || typeof next.cookieConfigured !== 'boolean') {
      return {
        ok: false,
        error: new Error(
          'QwenCloud Cookie headers can only be changed in the desktop app on the computer running Orca.'
        )
      }
    }
    return { ok: true, status: next }
  } catch (error) {
    return { ok: false, error }
  }
}

/** Key by owner so switching credential hosts resets drafts. */
export function useQwenTokenPlanCredentials(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const t = useTranslate()
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const [status, setStatus] = useState<QwenTokenPlanCredentialsStatus | null>(null)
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
    void callQwenTokenPlanCredentials(readTarget, 'getStatus').then(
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
    setCredentialBusy(true)
    const outcome = await executeQwenTokenPlanCredentialUpdate(owner, action, cookieDraft)
    mutationPending.current = false
    setCredentialBusy(false)
    if (outcome.ok) {
      setStatus(outcome.status)
      setCookieDraft('')
      recordFeatureInteraction('usage-tracking')
      if (action === 'save') {
        toast.success(
          t(
            'auto.components.settings.QwenTokenPlanAccountsSection.cookieSaved',
            'QwenCloud Cookie header saved.'
          )
        )
      }
      return
    }
    if (outcome.error instanceof UsageCredentialsHostOutdatedError) {
      setAccess('outdated')
    }
    toast.error(
      t(
        'auto.components.settings.QwenTokenPlanAccountsSection.cookieSaveFailed',
        'QwenCloud Cookie header update failed.'
      ),
      {
        description: outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
      }
    )
  }

  return {
    status,
    access,
    cookieDraft,
    setCookieDraft,
    credentialBusy,
    saveCookie: () => updateCredential('save'),
    clearCookie: () => updateCredential('clear')
  }
}
