import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../../store/index'
import type { DeepSeekCredentialsStatus } from '../../../../../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  callDeepSeekCredentials,
  UsageCredentialsHostOutdatedError
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

const HOST_ONLY_DEEPSEEK_KEY_ERROR =
  'DeepSeek API keys can only be changed in the desktop app on the computer running Orca.'

async function executeDeepSeekCredentialUpdate(
  owner: RuntimeClientTarget,
  action: 'save' | 'clear',
  apiKeyDraft: string
): Promise<{ ok: true; status: DeepSeekCredentialsStatus } | { ok: false; error: unknown }> {
  try {
    const next =
      action === 'save'
        ? await callDeepSeekCredentials(owner, 'saveApiKey', apiKeyDraft.trim())
        : await callDeepSeekCredentials(owner, 'clearApiKey')
    if (
      !next ||
      typeof next.apiKeyConfigured !== 'boolean' ||
      typeof next.envKeyConfigured !== 'boolean'
    ) {
      return { ok: false, error: new Error(HOST_ONLY_DEEPSEEK_KEY_ERROR) }
    }
    return { ok: true, status: next }
  } catch (error) {
    return { ok: false, error }
  }
}

/** Key by owner so switching DeepSeek credential hosts resets drafts. */
export function useDeepSeekCredentials(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const t = useTranslate()
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const [status, setStatus] = useState<DeepSeekCredentialsStatus | null>(null)
  const [access, setAccess] = useState<UsageCredentialAccess>(
    owner.kind === 'local' ? 'ready' : 'checking'
  )
  const [apiKeyDraft, setApiKeyDraft] = useState('')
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
    void callDeepSeekCredentials(readTarget, 'getStatus').then(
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
    const outcome = await executeDeepSeekCredentialUpdate(owner, action, apiKeyDraft)
    mutationPending.current = false
    setCredentialBusy(false)
    if (outcome.ok) {
      setStatus(outcome.status)
      setApiKeyDraft('')
      recordFeatureInteraction('usage-tracking')
      if (action === 'save') {
        toast.success(
          t('auto.components.settings.DeepSeekAccountsSection.keySaved', 'DeepSeek API key saved.')
        )
      }
      return
    }
    if (outcome.error instanceof UsageCredentialsHostOutdatedError) {
      setAccess('outdated')
    }
    toast.error(
      t(
        'auto.components.settings.DeepSeekAccountsSection.keySaveFailed',
        'DeepSeek API key update failed.'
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
