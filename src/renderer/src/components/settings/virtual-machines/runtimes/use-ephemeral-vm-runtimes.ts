import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { ephemeralVmCleanupErrorText } from '@/runtime/ephemeral-vm/ephemeral-vm-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  getVisibleEphemeralVmRuntimes,
  hasCleanupFailed,
  hasCleanupStopped,
  isCleanupRunning
} from './ephemeral-vm-runtime-status'

/** The Cloud VMs Orca still knows about, read again every second while one starts or is cleaned up. */
export function useEphemeralVmRuntimes() {
  const t = useTranslate()
  const [runtimes, setRuntimes] = useState<EphemeralVmRuntimeRecord[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [cleaningId, setCleaningId] = useState<string | null>(null)
  const [stoppingId, setStoppingId] = useState<string | null>(null)
  const mountedRef = useMountedRef()

  const refresh = useCallback(
    async (showLoading = true, reportError = true): Promise<void> => {
      if (mountedRef.current && showLoading) {
        setIsLoading(true)
      }
      try {
        const nextRuntimes = await window.api.ephemeralVm.listRuntimes()
        if (mountedRef.current) {
          setRuntimes(getVisibleEphemeralVmRuntimes(nextRuntimes))
        }
      } catch (error) {
        if (mountedRef.current && reportError) {
          toast.error(
            readIpcErrorDetail(error) ??
              translate(
                'auto.components.settings.EphemeralVmRuntimesSection.cloudVmLoadFailed',
                'Couldn’t load Cloud VM runtimes.'
              )
          )
        }
      }
      if (mountedRef.current && showLoading) {
        setIsLoading(false)
      }
    },
    [mountedRef]
  )

  useEffect(() => {
    void refresh()
  }, [refresh])

  const hasRunningLifecycle =
    runtimes.some((runtime) => isCleanupRunning(runtime) || runtime.status === 'provisioning') ||
    cleaningId !== null
  useEffect(() => {
    if (!hasRunningLifecycle) {
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      await refresh(false, false)
      if (!cancelled) {
        timer = setTimeout(() => void poll(), 1_000)
      }
    }
    timer = setTimeout(() => void poll(), 1_000)
    return () => {
      cancelled = true
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [hasRunningLifecycle, refresh])

  /** Throws when the clean-up failed. */
  const requestCleanup = async (runtimeId: string): Promise<void> => {
    const cleaned = await window.api.ephemeralVm.cleanup({ runtimeId })
    if (hasCleanupStopped(cleaned)) {
      await refresh(false)
      return
    }
    if (hasCleanupFailed(cleaned)) {
      throw new Error(
        ephemeralVmCleanupErrorText(cleaned) ??
          t(
            'auto.components.settings.EphemeralVmRuntimesSection.cloudVmCleanupFailedToast',
            'Couldn’t clean up Cloud VM runtime.'
          )
      )
    }
    if (mountedRef.current) {
      toast.success(
        cleaned.cleanupStatus === 'disabled'
          ? t(
              'auto.components.settings.EphemeralVmRuntimesSection.cloudVmMarkedCleaned',
              'Marked Cloud VM runtime as cleaned.'
            )
          : t(
              'auto.components.settings.EphemeralVmRuntimesSection.cloudVmCleaned',
              'Cleaned up Cloud VM runtime.'
            )
      )
    }
    await refresh()
  }

  const cleanupRuntime = async (runtime: EphemeralVmRuntimeRecord): Promise<void> => {
    setCleaningId(runtime.id)
    try {
      await requestCleanup(runtime.id)
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            t(
              'auto.components.settings.EphemeralVmRuntimesSection.cloudVmCleanupFailedToast',
              'Couldn’t clean up Cloud VM runtime.'
            )
        )
        await refresh()
      }
    }
    if (mountedRef.current) {
      setCleaningId(null)
    }
  }

  const writeCleanupCommand = async (
    runtimeId: string,
    onCopied: (message: string) => void
  ): Promise<void> => {
    const result = await window.api.ephemeralVm.getCleanupCommand({ runtimeId })
    const text = result.command
      ? `${result.command}\n\n# Cleanup payload:\n${result.payloadJson}`
      : result.payloadJson
    await window.api.ui.writeClipboardText(text)
    if (mountedRef.current) {
      onCopied(
        result.command
          ? t(
              'auto.components.settings.EphemeralVmRuntimesSection.copiedCleanupCommand',
              'Copied cleanup command.'
            )
          : t(
              'auto.components.settings.EphemeralVmRuntimesSection.copiedCleanupPayload',
              'Copied cleanup payload.'
            )
      )
    }
  }

  const copyCleanupCommand = async (
    runtime: EphemeralVmRuntimeRecord,
    onCopied: (message: string) => void
  ): Promise<void> => {
    try {
      await writeCleanupCommand(runtime.id, onCopied)
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            t(
              'auto.components.settings.EphemeralVmRuntimesSection.copyCleanupFailed',
              'Couldn’t copy cleanup command.'
            )
        )
      }
    }
  }

  const forgetRuntime = async (runtime: EphemeralVmRuntimeRecord): Promise<void> => {
    try {
      await window.api.ephemeralVm.forgetRuntime({ runtimeId: runtime.id })
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            t(
              'auto.components.settings.EphemeralVmRuntimesSection.removeFromListFailed',
              'Couldn’t remove Cloud VM runtime from the list.'
            )
        )
      }
    }
    await refresh(false)
  }

  const stopCleanup = async (
    runtime: EphemeralVmRuntimeRecord,
    onStopped: () => void
  ): Promise<void> => {
    setStoppingId(runtime.id)
    try {
      await window.api.ephemeralVm.stopCleanup({ runtimeId: runtime.id })
      if (mountedRef.current) {
        onStopped()
        await refresh(false)
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            t(
              'auto.components.settings.EphemeralVmRuntimesSection.stopCleanupFailed',
              'Couldn’t stop Cloud VM cleanup.'
            )
        )
        await refresh(false)
      }
    }
    if (mountedRef.current) {
      setStoppingId(null)
    }
  }

  return {
    runtimes,
    isLoading,
    cleaningId,
    stoppingId,
    refresh,
    cleanupRuntime,
    copyCleanupCommand,
    forgetRuntime,
    stopCleanup
  }
}
