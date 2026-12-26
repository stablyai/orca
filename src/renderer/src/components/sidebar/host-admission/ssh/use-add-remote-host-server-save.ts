// Saving a remote server pairing: staged verification that Cancel aborts, then refreshing the catalog.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { ParseHostAccessLinkResult } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import type {
  PairingVerificationCancelResult,
  PairingVerificationStage
} from '../../../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import {
  startPairingVerification,
  type PairingVerificationSession
} from '@/lib/remote-pairing/verify-and-add-from-pairing-code'
import {
  translateHostAccessLinkError,
  translateRemotePairingFailureDescription
} from '@/lib/remote-pairing/remote-pairing-copy'
import { remoteServerPairingFailureMessage } from '@/lib/remote-pairing/remote-server-pairing-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'

type AddRemoteHostServerSaveInputs = {
  serverName: string
  pairingCode: string
  allowLoopback: boolean
  parsedServerLink: ParseHostAccessLinkResult
  reset: () => void
  close: () => void
}

export function useAddRemoteHostServerSave({
  serverName,
  pairingCode,
  allowLoopback,
  parsedServerLink,
  reset,
  close
}: AddRemoteHostServerSaveInputs): {
  stage: PairingVerificationStage | null
  cancel: () => Promise<PairingVerificationCancelResult | null>
  save: () => Promise<void>
} {
  const t = useTranslate()
  const [stage, setStage] = useState<PairingVerificationStage | null>(null)
  const request = useRef<{ generation: number; session: PairingVerificationSession } | null>(null)
  const generationRef = useRef(0)
  const setRuntimeEnvironments = appStoreActions.setRuntimeEnvironments
  const readRuntimeHostStatusSnapshots = appStoreActions.readRuntimeHostStatusSnapshots

  useEffect(
    () => () => {
      generationRef.current += 1
      const active = request.current
      request.current = null
      void active?.session.cancel()
    },
    []
  )

  const cancel = async (): Promise<PairingVerificationCancelResult | null> => {
    const active = request.current
    if (!active) {
      return null
    }
    const outcome = await active.session.cancel()
    if (outcome === 'cancelled' && request.current === active) {
      request.current = null
      generationRef.current += 1
      setStage(null)
    }
    return outcome
  }

  const save = async (): Promise<void> => {
    const trimmedName = serverName.trim()
    const trimmedPairingCode = pairingCode.trim()
    if (!parsedServerLink.ok) {
      toast.error(translateHostAccessLinkError(parsedServerLink.kind))
      return
    }
    if (parsedServerLink.value.endpointKind === 'loopback' && !allowLoopback) {
      toast.error(
        t(
          'auto.components.sidebar.AddRemoteHostDialog.loopbackBlocked',
          'Enable the SSH tunnel override or create a new link using the other host’s Tailscale or LAN address.'
        )
      )
      return
    }

    const generation = generationRef.current + 1
    generationRef.current = generation
    const isCurrent = (): boolean => generation === generationRef.current
    setStage('verifying')
    const session = startPairingVerification(
      window.api.runtimeEnvironments,
      {
        name: trimmedName,
        pairingCode: trimmedPairingCode,
        allowLoopback
      },
      {
        onStage: (next) => {
          if (generation === generationRef.current) {
            setStage(next)
          }
        }
      }
    )
    const active = { generation, session }
    request.current = active
    await runWithFinally(
      async () => {
        try {
          const result = await session.result
          if (!isCurrent()) {
            return
          }
          if (!result.ok) {
            if (result.kind === 'cancelled') {
              return
            }
            toast.error(
              result.kind === 'environment-save-failed'
                ? remoteServerPairingFailureMessage(result)
                : translateRemotePairingFailureDescription(
                    result.kind,
                    parsedServerLink.value.displayEndpoint
                  )
            )
            return
          }
          setStage('connecting')
          const environments = await window.api.runtimeEnvironments.list()
          if (!isCurrent()) {
            return
          }
          setRuntimeEnvironments(environments)
          await readRuntimeHostStatusSnapshots()
          if (!isCurrent()) {
            return
          }
          toast.success(
            result.updatedExisting
              ? t(
                  'auto.components.sidebar.AddRemoteHostDialog.serverAlreadyPaired',
                  'This server is already paired as {{value0}}; updated its connection.',
                  { value0: result.environment.name }
                )
              : t('auto.components.sidebar.AddRemoteHostDialog.serverSaved', 'Remote server added.')
          )
          reset()
          close()
        } catch (error) {
          if (!isCurrent()) {
            return
          }
          toast.error(
            readIpcErrorDetail(error) ??
              t(
                'auto.components.sidebar.AddRemoteHostDialog.serverSaveFailed',
                'Failed to add remote server.'
              )
          )
        }
      },
      () => {
        if (generation === generationRef.current) {
          if (request.current === active) {
            request.current = null
          }
          setStage(null)
        }
      }
    )
  }

  return { stage, cancel, save }
}
