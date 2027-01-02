import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import { clearForgottenWebEnvironment } from '@/store/slices/runtime-status/runtime-status-hydration'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PairingVerificationStage } from '#shared/remote-runtime/pairing/remote-pairing-verification'
import {
  startPairingVerification,
  type PairingVerificationSession
} from '@/lib/remote-pairing/verify-and-add-from-pairing-code'
import { isRuntimeEnvironmentRemovalBlocked } from './runtime-environment-host-details'
import { defaultServerNameForAccessLink } from '../../../../../../shared/remote-runtime/host-catalog/runtime-host-default-name'
import { forgetCachedRuntimeHostDetails } from './use-runtime-environment-catalog'
import type { RuntimeHostAccessFailure } from '../../../runtime-access/RuntimeHostAccessFailureAlert'
import { dismissWslHostRefusalUnlessKept } from '@/runtime/hosts/wsl/wsl-host-refusal-toast'
import { warnWslHostServerStop } from '../../../sidebar/host-lifecycle/wsl-host-removal'

type RuntimeEnvironmentMutationActionParams = {
  settings: GlobalSettings
  mountedRef: MutableRefObject<boolean>
  setAddServerFormOpen: (open: boolean) => void
  loadEnvironments: (verified?: {
    environmentId: string
    runtimeStatus: RuntimeStatus
  }) => Promise<void>
}

export function useRuntimeEnvironmentMutationActions({
  settings,
  mountedRef,
  setAddServerFormOpen,
  loadEnvironments
}: RuntimeEnvironmentMutationActionParams) {
  const t = useTranslate()
  const [saveStage, setSaveStage] = useState<PairingVerificationStage | null>(null)
  const saveRequest = useRef<{
    generation: number
    session: PairingVerificationSession
  } | null>(null)
  const saveGeneration = useRef(0)
  const isSaving = saveStage !== null
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [pairingCode, setPairingCode] = useState('')
  const [addServerFailure, setAddServerFailure] = useState<RuntimeHostAccessFailure | null>(null)

  useEffect(
    () => () => {
      saveGeneration.current += 1
      const active = saveRequest.current
      saveRequest.current = null
      void active?.session.cancel()
    },
    []
  )

  const closeAddServerForm = (): void => {
    const active = saveRequest.current
    if (active) {
      void active.session.cancel().then((outcome) => {
        // A committed handoff must still report its saved or failed result instead of closing silently.
        if (outcome !== 'cancelled' || saveRequest.current !== active) {
          return
        }
        saveRequest.current = null
        saveGeneration.current += 1
        if (mountedRef.current) {
          setSaveStage(null)
        }
        setAddServerFormOpen(false)
        setName('')
        setPairingCode('')
        setAddServerFailure(null)
      })
      return
    }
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
    const generation = saveGeneration.current + 1
    saveGeneration.current = generation
    const isCurrent = (): boolean => generation === saveGeneration.current
    setSaveStage('verifying')
    const session = startPairingVerification(
      window.api.runtimeEnvironments,
      {
        name: trimmedName,
        pairingCode: trimmedPairingCode,
        allowLoopback
      },
      {
        onStage: (stage) => {
          if (generation === saveGeneration.current) {
            setSaveStage(stage)
          }
        }
      }
    )
    const active = { generation, session }
    saveRequest.current = active
    try {
      // Main distinguishes duplicate names from refreshing the same saved server.
      const result = await session.result
      if (!isCurrent()) {
        return
      }
      if (!result.ok) {
        if (result.kind === 'cancelled') {
          return
        }
        if (mountedRef.current) {
          setAddServerFailure(result)
        }
        return
      }
      if (mountedRef.current) {
        setName('')
        setPairingCode('')
      }
      setSaveStage('connecting')
      // The verified snapshot already proves reachability; no second dial is needed.
      await loadEnvironments({
        environmentId: result.environment.id,
        runtimeStatus: result.runtimeStatus
      })
      if (!isCurrent()) {
        return
      }
      if (mountedRef.current) {
        if (result.updatedExisting) {
          toast.success(
            t(
              'auto.components.settings.RuntimeEnvironmentsPane.serverAlreadyPaired',
              'This server is already paired as {{value0}}; updated its connection.',
              { value0: result.environment.name }
            )
          )
        } else {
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
      if (!isCurrent()) {
        return
      }
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            t(
              'auto.components.settings.RuntimeEnvironmentsPane.6cb6eae14f',
              'Failed to save runtime environment.'
            )
        )
      }
    } finally {
      if (generation === saveGeneration.current) {
        if (saveRequest.current === active) {
          saveRequest.current = null
        }
        if (mountedRef.current) {
          setSaveStage(null)
        }
      }
    }
  }

  const removeEnvironment = async (
    environment: PublicKnownRuntimeEnvironment,
    clearDefault = false
  ): Promise<boolean> => {
    setRemovingId(environment.id)
    setRemoveError(null)
    try {
      const blocked = clearDefault
        ? !(await clearForgottenWebEnvironment(useAppStore.getState, environment, true))
        : isRuntimeEnvironmentRemovalBlocked(settings.activeRuntimeEnvironmentId, environment.id)
      if (blocked) {
        if (mountedRef.current) {
          setRemoveError(
            clearDefault
              ? t(
                  'auto.components.settings.RuntimeEnvironmentsPane.actionErrors.removeFailed',
                  'Failed to remove runtime environment.'
                )
              : t(
                  'auto.components.settings.RuntimeEnvironmentsPane.removeDefaultServerRowMenuBlocked',
                  'This server is the default host for new projects. Change the default from a server’s ⋯ menu before removing it.'
                )
          )
        }
        return false
      }
      const removal = clearDefault
        ? undefined
        : await window.api.runtimeEnvironments
            .remove({ selector: environment.id })
            .catch(async (error: unknown) => {
              if (!(await clearForgottenWebEnvironment(useAppStore.getState, environment))) {
                throw error
              }
            })
      dismissWslHostRefusalUnlessKept(environment.id, removal?.serverStop)
      forgetCachedRuntimeHostDetails(environment.id)
      await loadEnvironments()
      // A WSL host whose Remove couldn't prove its server stopped says so instead of "Removed".
      if (mountedRef.current && !warnWslHostServerStop(environment.id, removal?.serverStop)) {
        toast.success(
          t('auto.components.settings.RuntimeEnvironmentsPane.b5b5114cb0', 'Removed {{value0}}.', {
            value0: environment.name
          })
        )
      }
      return true
    } catch (error) {
      const message =
        readIpcErrorDetail(error) ??
        t(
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
    saveStage,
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
