import { useEffect, useRef, useState } from 'react'
import type { SkillInstallProgress } from '../../../../../shared/skills/sharing/skill-sharing-contract'
import { useTranslate } from '@/i18n/use-translate'

export function useSkillInstallProgress(open = true): {
  activeOperationId: string | null
  phaseLabel: string | null
  cancelError: string | null
  cancel: (environmentId: string) => Promise<void>
  resetCancel: () => void
  begin: (operationId: string) => void
  finish: () => void
} {
  const t = useTranslate()
  const [activeOperationId, setActiveOperationId] = useState<string | null>(null)
  const activeOperationIdRef = useRef<string | null>(null)
  const cancelRequest = useRef(0)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [progress, setProgress] = useState<SkillInstallProgress | null>(null)

  const listen = open || activeOperationId !== null
  useEffect(() => {
    if (!listen) {
      return
    }
    return window.api.skills.onInstallProgress((progress) => {
      if (progress.operationId === activeOperationIdRef.current) {
        setProgress(progress)
      }
    })
  }, [listen])

  const cancel = async (environmentId: string): Promise<void> => {
    const operationId = activeOperationIdRef.current
    if (!operationId) {
      return
    }
    const request = ++cancelRequest.current
    setCancelError(null)
    let message: string | null = null
    try {
      const result = await window.api.skills.cancelInstall({
        operationId,
        ...(environmentId === 'local' ? {} : { environmentId })
      })
      if (!result.cancelled) {
        message = t(
          'auto.components.skills.install.destinationAlreadyFinished',
          'The destination had already finished this installation.'
        )
      }
    } catch (cause) {
      console.warn('[skills] cancel install failed:', cause)
      message = t(
        'components.managed-runtime.cancelFailed',
        "Couldn't cancel the installation. Try again."
      )
    }
    if (request === cancelRequest.current) {
      setCancelError(message)
    }
  }

  const resetCancel = (): void => {
    cancelRequest.current += 1
    setCancelError(null)
  }

  return {
    activeOperationId,
    cancelError,
    cancel,
    resetCancel,
    phaseLabel: progress?.currentSkill
      ? t(
          'auto.components.skills.skill-install-progress-state.currentSkill',
          'Installing {{value0}} of {{value1}}: {{value2}}…',
          {
            value0: progress.currentSkill.index,
            value1: progress.currentSkill.total,
            value2: progress.currentSkill.name
          }
        )
      : progress
        ? progress.phase === 'authorizing'
          ? t('auto.components.skills.install.authorizing', 'Authorizing package access…')
          : t(
              'auto.components.skills.install.installing',
              'Downloading, verifying, and installing…'
            )
        : null,
    begin: (operationId) => {
      resetCancel()
      activeOperationIdRef.current = operationId
      setActiveOperationId(operationId)
      setProgress({ operationId, phase: 'authorizing' })
    },
    finish: () => {
      activeOperationIdRef.current = null
      setActiveOperationId(null)
      setProgress(null)
    }
  }
}
