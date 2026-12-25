import { useInlineSuccess } from '@/hooks/use-inline-success'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { ZcodePlanCredentialsStatus } from '../../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  callZcodePlanCredentials,
  removeZcodePlanOnOwner,
  selectZcodePlanOnOwner,
  saveZcodePlanOnOwner,
  UsageCredentialsHostOutdatedError,
  type ZcodePlanSaveRequest
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'
import { appStoreActions } from '@/store/actions'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

function isValidStatus(
  next: ZcodePlanCredentialsStatus | null | undefined
): next is ZcodePlanCredentialsStatus {
  return Boolean(
    next &&
    typeof next.apiKeyConfigured === 'boolean' &&
    typeof next.zcodeCliConfigured === 'boolean'
  )
}

/** Key by owner so switching GLM credential hosts resets drafts. */
export function useZcodePlanCredentials(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const t = useTranslate()
  const saved = useInlineSuccess()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [status, setStatus] = useState<ZcodePlanCredentialsStatus | null>(null)
  const [access, setAccess] = useState<UsageCredentialAccess>(
    owner.kind === 'local' ? 'ready' : 'checking'
  )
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
    void callZcodePlanCredentials(readTarget, 'getStatus').then(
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

  const supportsMultiPlan =
    status === null
      ? owner.kind === 'local'
      : !status.detailsUnavailable && Array.isArray(status.plans)

  const showUpdateFailed = (description: string | undefined): void => {
    toast.error(
      t(
        'auto.components.settings.ZcodePlanAccountsSection.keySaveFailed',
        'GLM Coding Plan credential update failed.'
      ),
      { description }
    )
  }

  const showHostOnlyError = (): void => {
    showUpdateFailed(
      t(
        'auto.components.settings.ZcodePlanAccountsSection.hostOnly',
        'Change the plan site and API key in the desktop app on the computer running Orca.'
      )
    )
  }

  const runMutation = async (
    mutate: () => Promise<ZcodePlanCredentialsStatus>,
    options: { requireConfigured?: boolean; confirmSaved?: boolean }
  ): Promise<boolean> => {
    if (mutationPending.current) {
      return false
    }
    readGeneration.current += 1
    mutationPending.current = true
    saved.clear()
    setCredentialBusy(true)
    try {
      const next = await mutate()
      if (!isValidStatus(next)) {
        showHostOnlyError()
        return false
      }
      if (options.requireConfigured && !next.apiKeyConfigured) {
        showUpdateFailed(undefined)
        return false
      }
      setStatus(next)
      recordFeatureInteraction('usage-tracking')
      if (options.confirmSaved) {
        saved.confirm(
          t('auto.components.settings.ZcodePlanAccountsSection.planSaved', 'GLM Coding Plan saved.')
        )
      }
      return true
    } catch (error) {
      if (error instanceof UsageCredentialsHostOutdatedError) {
        setAccess('outdated')
      }
      showUpdateFailed(
        error instanceof Error ? displayIpcErrorMessage(error.message, t) : String(error)
      )
      return false
    } finally {
      mutationPending.current = false
      setCredentialBusy(false)
    }
  }

  const savePlan = async (plan: ZcodePlanSaveRequest): Promise<boolean> => {
    const trimmedKey = plan.apiKey?.trim()
    if (!supportsMultiPlan) {
      if (!trimmedKey) {
        return true
      }
      return runMutation(() => callZcodePlanCredentials(owner, 'saveApiKey', trimmedKey), {
        requireConfigured: true,
        confirmSaved: true
      })
    }
    const payload: ZcodePlanSaveRequest = {
      ...(plan.id !== undefined ? { id: plan.id } : {}),
      ...(plan.label !== undefined ? { label: plan.label.trim() } : {}),
      ...(plan.site !== undefined ? { site: plan.site } : {}),
      ...(trimmedKey ? { apiKey: trimmedKey } : {})
    }
    return runMutation(() => saveZcodePlanOnOwner(owner, payload), {
      requireConfigured: plan.id === undefined,
      confirmSaved: true
    })
  }

  const removePlan = async (id: string): Promise<boolean> => {
    if (!supportsMultiPlan) {
      return runMutation(() => callZcodePlanCredentials(owner, 'clearApiKey'), {})
    }
    return runMutation(() => removeZcodePlanOnOwner(owner, id), {})
  }

  const selectPlan = async (id: string): Promise<boolean> =>
    runMutation(() => selectZcodePlanOnOwner(owner, id), {})

  return {
    status,
    access,
    supportsMultiPlan,
    credentialBusy,
    statusRegion: saved.statusRegion,
    clearStatusMessage: () => saved.clear(),
    savePlan,
    removePlan,
    selectPlan
  }
}
