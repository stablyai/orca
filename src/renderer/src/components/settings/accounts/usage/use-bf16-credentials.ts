import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Bf16CredentialsStatus } from '#shared/agent-accounts/usage-credentials/bf16-credentials-status'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useInlineSuccess } from '@/hooks/use-inline-success'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  callBf16Credentials,
  UsageCredentialsHostOutdatedError
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import { appStoreActions } from '@/store/actions'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

type Bf16CredentialUpdateOutcome =
  | { ok: true; status: Bf16CredentialsStatus }
  | { ok: false; hostOnly: true }
  | { ok: false; hostOnly?: false; error: unknown }

async function executeBf16CredentialUpdate(
  owner: RuntimeClientTarget,
  action: 'save' | 'clear',
  apiKeyDraft: string
): Promise<Bf16CredentialUpdateOutcome> {
  try {
    const next =
      action === 'save'
        ? await callBf16Credentials(owner, 'saveApiKey', apiKeyDraft.trim())
        : await callBf16Credentials(owner, 'clearApiKey')
    if (
      !next ||
      typeof next.apiKeyConfigured !== 'boolean' ||
      typeof next.envKeyConfigured !== 'boolean'
    ) {
      return { ok: false, hostOnly: true }
    }
    if (action === 'save' && !next.apiKeyConfigured) {
      return { ok: false, error: null }
    }
    return { ok: true, status: next }
  } catch (error) {
    return { ok: false, error }
  }
}

function bf16CredentialFailureDetail(
  outcome: Exclude<Bf16CredentialUpdateOutcome, { ok: true }>,
  t: Translate
): string | undefined {
  if (outcome.hostOnly) {
    return t(
      'auto.components.settings.Bf16AccountsSection.hostOnly',
      'Change the bf16.ai API key in the desktop app on the computer running Orca.'
    )
  }
  if (outcome.error == null) {
    return undefined
  }
  return outcome.error instanceof Error
    ? displayIpcErrorMessage(outcome.error.message, t)
    : String(outcome.error)
}

/** Key by owner so switching bf16.ai credential hosts resets drafts. */
export function useBf16Credentials(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const t = useTranslate()
  const saved = useInlineSuccess()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [status, setStatus] = useState<Bf16CredentialsStatus | null>(null)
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
    void callBf16Credentials(readTarget, 'getStatus').then(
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
    const outcome = await executeBf16CredentialUpdate(owner, action, apiKeyDraft)
    mutationPending.current = false
    setCredentialBusy(false)
    if (outcome.ok) {
      setStatus(outcome.status)
      setApiKeyDraft('')
      recordFeatureInteraction('usage-tracking')
      if (action === 'save') {
        saved.confirm(
          t('auto.components.settings.Bf16AccountsSection.keySaved', 'bf16.ai API key saved.')
        )
      }
      return
    }
    if (!outcome.hostOnly && outcome.error instanceof UsageCredentialsHostOutdatedError) {
      setAccess('outdated')
    }
    toast.error(
      t(
        'auto.components.settings.Bf16AccountsSection.keySaveFailed',
        'bf16.ai API key update failed.'
      ),
      { description: bf16CredentialFailureDetail(outcome, t) }
    )
  }

  return {
    status,
    access,
    apiKeyDraft,
    saved,
    setApiKeyDraft,
    credentialBusy,
    saveApiKey: () => updateCredential('save'),
    clearApiKey: () => updateCredential('clear')
  }
}
