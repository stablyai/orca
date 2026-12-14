import { useRef, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isRuntimeEnvironmentRemovalBlocked } from './runtime-environment-host-details'
import { defaultServerNameForAccessLink } from '../../../../../../shared/remote-runtime/host-catalog/runtime-host-default-name'
import { forgetCachedRuntimeHostDetails } from './use-runtime-environment-catalog'
import type { RuntimeHostAccessFailure } from '../../../runtime-access/RuntimeHostAccessFailureAlert'
import { warnWslHostServerStop } from '../../../sidebar/host-lifecycle/wsl-host-removal'
import { retryWhileAwaitingDeviceApproval } from '@/lib/device-approval-wait'
import { deviceApprovalRefusalMessage } from '../../../../../../shared/remote-runtime/pairing/device-approval-contract'

type RuntimeEnvironmentMutationActionParams = {
  settings: GlobalSettings
  allowLocalRuntime: boolean
  mountedRef: MutableRefObject<boolean>
  setAddServerFormOpen: (open: boolean) => void
  loadEnvironments: (verified?: {
    environmentId: string
    runtimeStatus: RuntimeStatus
  }) => Promise<void>
  connectEnvironment: (environment: PublicKnownRuntimeEnvironment) => Promise<boolean>
}

export function useRuntimeEnvironmentMutationActions({
  settings,
  allowLocalRuntime,
  mountedRef,
  setAddServerFormOpen,
  loadEnvironments,
  connectEnvironment
}: RuntimeEnvironmentMutationActionParams) {
  const t = useTranslate()
  const [isSaving, setIsSaving] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [pairingCode, setPairingCode] = useState('')
  const [addServerFailure, setAddServerFailure] = useState<RuntimeHostAccessFailure | null>(null)
  // Bumped to abandon a pairing that is waiting on the other host's approval.
  const approvalWaitGenerationRef = useRef(0)

  const closeAddServerForm = (): void => {
    if (isSaving && addServerFailure?.kind !== 'device-approval-pending') {
      return
    }
    approvalWaitGenerationRef.current += 1
    setAddServerFormOpen(false)
    setName('')
    setPairingCode('')
    setAddServerFailure(null)
  }

  const addEnvironment = async (allowLoopback: boolean): Promise<void> => {
    const trimmedPairingCode = pairingCode.trim()
    const trimmedName =
      name.trim() ||
      defaultServerNameForAccessLink(trimmedPairingCode, useAppStore.getState().runtimeEnvironments)
    if (!trimmedName || !trimmedPairingCode) {
      toast.error(
        t(
          'auto.components.settings.RuntimeEnvironmentsPane.0c55a47480',
          'Name and pairing code are required.'
        )
      )
      return
    }
    setAddServerFailure(null)
    setIsSaving(true)
    try {
      // Main distinguishes duplicate names from refreshing the same saved server.
      const generation = ++approvalWaitGenerationRef.current
      const result = await retryWhileAwaitingDeviceApproval(
        () =>
          window.api.runtimeEnvironments.verifyAndAddFromPairingCode({
            name: trimmedName,
            pairingCode: trimmedPairingCode,
            allowLoopback
          }),
        {
          isCancelled: () =>
            !mountedRef.current || generation !== approvalWaitGenerationRef.current,
          onWaiting: (approval) =>
            setAddServerFailure({
              kind: 'device-approval-pending',
              message: deviceApprovalRefusalMessage(approval),
              approval
            })
        }
      )
      if (!result) {
        return
      }
      if (!result.ok) {
        if (mountedRef.current) {
          setAddServerFailure(result)
        }
        return
      }
      if (mountedRef.current) {
        setAddServerFailure(null)
        setName('')
        setPairingCode('')
      }
      await loadEnvironments({
        environmentId: result.environment.id,
        runtimeStatus: result.runtimeStatus
      })
      if (result.updatedExisting && mountedRef.current) {
        toast.success(
          t(
            'auto.components.settings.RuntimeEnvironmentsPane.serverAlreadyPaired',
            'This server is already paired as {{value0}}; updated its connection.',
            { value0: result.environment.name }
          )
        )
      }
      if (!allowLocalRuntime) {
        const connected = await connectEnvironment(result.environment)
        // Rollback must not remove an existing server refreshed by this pairing.
        if (!connected && !result.updatedExisting) {
          await window.api.runtimeEnvironments.remove({ selector: result.environment.id })
          await loadEnvironments()
          return
        }
      } else if (!result.updatedExisting) {
        if (mountedRef.current) {
          toast.success(
            t(
              'auto.components.settings.RuntimeEnvironmentsPane.connectedNewProjectsRowMenuHint',
              'Connected to {{value0}}. To create new projects there by default, choose Open new projects here in its ⋯ menu.',
              { value0: result.environment.name }
            )
          )
        }
      }
      if (mountedRef.current) {
        setAddServerFormOpen(false)
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          error instanceof Error
            ? error.message
            : t(
                'auto.components.settings.RuntimeEnvironmentsPane.6cb6eae14f',
                'Failed to save runtime environment.'
              )
        )
      }
    } finally {
      if (mountedRef.current) {
        setIsSaving(false)
      }
    }
  }

  const removeEnvironment = async (
    environment: PublicKnownRuntimeEnvironment
  ): Promise<boolean> => {
    setRemovingId(environment.id)
    setRemoveError(null)
    try {
      if (isRuntimeEnvironmentRemovalBlocked(settings.activeRuntimeEnvironmentId, environment.id)) {
        if (mountedRef.current) {
          setRemoveError(
            t(
              'auto.components.settings.RuntimeEnvironmentsPane.removeDefaultServerRowMenuBlocked',
              'This server is the default host for new projects. Change the default from a server’s ⋯ menu before removing it.'
            )
          )
        }
        return false
      }
      const removal = await window.api.runtimeEnvironments.remove({ selector: environment.id })
      forgetCachedRuntimeHostDetails(environment.id)
      await loadEnvironments()
      // A WSL host whose Remove couldn't prove its server stopped says so instead of "Removed".
      if (mountedRef.current && !warnWslHostServerStop(removal?.serverStop)) {
        toast.success(
          t('auto.components.settings.RuntimeEnvironmentsPane.b5b5114cb0', 'Removed {{value0}}.', {
            value0: environment.name
          })
        )
      }
      return true
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t(
              'auto.components.settings.RuntimeEnvironmentsPane.actionErrors.removeFailed',
              'Failed to remove runtime environment.'
            )
      if (mountedRef.current) {
        setRemoveError(message)
        toast.error(message)
      }
      return false
    } finally {
      if (mountedRef.current) {
        setRemovingId(null)
      }
    }
  }

  return {
    isSaving,
    removingId,
    removeError,
    setRemoveError,
    name,
    setName,
    pairingCode,
    setPairingCode,
    addServerFailure,
    setAddServerFailure,
    closeAddServerForm,
    addEnvironment,
    removeEnvironment
  }
}
