import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../../store/index'
import type { OpenRouterCredentialsStatus } from '../../../../../../shared/agent-accounts/usage-credentials/openrouter-credentials-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  callOpenRouterCredentials,
  UsageCredentialsHostOutdatedError
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

const HOST_ONLY_OPENROUTER_KEY_ERROR =
  'OpenRouter API keys can only be changed in the desktop app on the computer running Orca.'

async function executeOpenRouterCredentialUpdate(
  owner: RuntimeClientTarget,
  action: 'save' | 'clear',
  apiKeyDraft: string
): Promise<{ ok: true; status: OpenRouterCredentialsStatus } | { ok: false; error: unknown }> {
  try {
    const next =
      action === 'save'
        ? await callOpenRouterCredentials(owner, 'saveApiKey', apiKeyDraft.trim())
        : await callOpenRouterCredentials(owner, 'clearApiKey')
    if (
      !next ||
      typeof next.apiKeyConfigured !== 'boolean' ||
      typeof next.envKeyConfigured !== 'boolean'
    ) {
      return { ok: false, error: new Error(HOST_ONLY_OPENROUTER_KEY_ERROR) }
    }
    return { ok: true, status: next }
  } catch (error) {
    return { ok: false, error }
  }
}

/** Key by owner so switching OpenRouter credential hosts resets drafts. */
export function useOpenRouterCredentials(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const t = useTranslate()
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const [status, setStatus] = useState<OpenRouterCredentialsStatus | null>(null)
  const [access, setAccess] = useState<UsageCredentialAccess>(
    owner.kind === 'local' ? 'ready' : 'checking'
  )
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [credentialBusy, setCredentialBusy] = useState(false)
  const [statusReloadNonce, setStatusReloadNonce] = useState(0)
  const readGeneration = useRef(0)
  const mutationPending = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const ownerEnvironmentId = owner.kind === 'environment' ? owner.environmentId : null

  useEffect(() => {
    if (mutationPending.current) {
      return
    }
    const request = ++readGeneration.current
    const readTarget: RuntimeClientTarget = ownerEnvironmentId
      ? { kind: 'environment', environmentId: ownerEnvironmentId }
      : LOCAL_OWNER
    void callOpenRouterCredentials(readTarget, 'getStatus').then(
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
  }, [updatedAt, ownerEnvironmentId, statusReloadNonce])

  const updateCredential = async (action: 'save' | 'clear'): Promise<void> => {
    if (mutationPending.current) {
      return
    }
    readGeneration.current += 1
    mutationPending.current = true
    setCredentialBusy(true)
    const outcome = await executeOpenRouterCredentialUpdate(owner, action, apiKeyDraft)
    mutationPending.current = false
    if (!mountedRef.current) {
      return
    }
    setCredentialBusy(false)
    if (outcome.ok) {
      setStatus(outcome.status)
      setApiKeyDraft('')
      recordFeatureInteraction('usage-tracking')
      if (action === 'save') {
        toast.success(
          t(
            'auto.components.settings.OpenRouterAccountsSection.keySaved',
            'OpenRouter API key saved.'
          )
        )
      }
      return
    }
    if (outcome.error instanceof UsageCredentialsHostOutdatedError) {
      setAccess('outdated')
    } else if (status === null) {
      setStatusReloadNonce((count) => count + 1)
    }
    toast.error(
      t(
        'auto.components.settings.OpenRouterAccountsSection.keySaveFailed',
        'OpenRouter API key update failed.'
      ),
      {
        description: outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
      }
    )
  }

  return {
    status,
    access,
    apiKeyDraft,
    setApiKeyDraft,
    credentialBusy,
    saveApiKey: () => updateCredential('save'),
    clearApiKey: () => updateCredential('clear')
  }
}
