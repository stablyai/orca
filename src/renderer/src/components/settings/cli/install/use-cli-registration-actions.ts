import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useCallback, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import type { CliInstallStatus } from '../../../../../../shared/cli/cli-install-types'
import { translate } from '@/i18n/i18n'
import { formatCliUserFacingDetail } from '@/lib/cli/cli-user-facing-detail'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  readCliInstallFailure,
  readCliInstallRejection,
  type CliInstallFailure
} from './cli-install-failure'

type CliRegistrationActionsOptions = {
  commandName: string
  mountedRef: MutableRefObject<boolean>
  onStatusChange: (status: CliInstallStatus) => void
  onSettled: () => void
}

export type CliRegistrationActions = {
  busyAction: 'install' | 'remove' | null
  statusRegion: React.JSX.Element
  installFailure: CliInstallFailure | null
  clearInstallFailure: () => void
  install: () => Promise<void>
  remove: () => Promise<void>
}

function unknownReason(): string {
  return translate(
    'auto.components.settings.CliSection.installFailureUnknownReason',
    'Orca could not finish CLI registration and reported no reason.'
  )
}

function failedTitle(commandName: string): string {
  return translate(
    'auto.components.settings.CliSection.a2b13efa94',
    'Failed to register `{{value0}}` in PATH.',
    { value0: commandName }
  )
}

export function useCliRegistrationActions({
  commandName,
  mountedRef,
  onStatusChange,
  onSettled
}: CliRegistrationActionsOptions): CliRegistrationActions {
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    4000,
    'block text-xs text-status-success'
  )
  const [busyAction, setBusyAction] = useState<'install' | 'remove' | null>(null)
  const [installFailure, setInstallFailure] = useState<CliInstallFailure | null>(null)
  const clearInstallFailure = useCallback((): void => setInstallFailure(null), [])

  const install = useCallback(async (): Promise<void> => {
    clear()
    setBusyAction('install')
    try {
      const next = await window.api.cli.install()
      if (!mountedRef.current) {
        return
      }
      onStatusChange(next)
      onSettled()
      // Registration refusals resolve as status data rather than throwing.
      const failure = readCliInstallFailure(next, unknownReason())
      setInstallFailure(failure)
      if (failure) {
        toast.error(failedTitle(next.commandName), { description: failure.reason })
        return
      }
      const registered = translate(
        'auto.components.settings.CliSection.9cbcd31338',
        'Registered `{{value0}}` in PATH.',
        { value0: next.commandName }
      )
      // Says which other Orca app lost the command; too long for the inline confirmation.
      if (next.detail?.startsWith('Replaced ')) {
        toast.success(registered, { description: formatCliUserFacingDetail(next.detail) })
      } else {
        announce(registered)
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      const failure = readCliInstallRejection(error, unknownReason())
      setInstallFailure(failure)
      // Closing reveals the persistent notice summarized by the toast.
      onSettled()
      toast.error(failedTitle(commandName), { description: failure.reason })
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }, [announce, clear, commandName, mountedRef, onSettled, onStatusChange])

  const remove = useCallback(async (): Promise<void> => {
    clear()
    setBusyAction('remove')
    try {
      const next = await window.api.cli.remove()
      if (mountedRef.current) {
        onStatusChange(next)
        onSettled()
        setInstallFailure(null)
        if (next.state !== 'not_installed') {
          toast.error(
            translate(
              'auto.components.settings.CliSection.d77352f2df',
              'Failed to remove `{{value0}}` from PATH.',
              { value0: next.commandName }
            ),
            { description: next.detail ?? undefined }
          )
          return
        }
        announce(
          translate(
            'auto.components.settings.CliSection.af5540930c',
            'Removed `{{value0}}` from PATH.',
            { value0: next.commandName }
          )
        )
      }
    } catch (error) {
      if (mountedRef.current) {
        const detail = readIpcErrorDetail(error)
        toast.error(
          detail
            ? formatCliUserFacingDetail(detail) || detail
            : translate(
                'auto.components.settings.CliSection.d77352f2df',
                'Failed to remove `{{value0}}` from PATH.',
                { value0: commandName }
              )
        )
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }, [announce, clear, commandName, mountedRef, onSettled, onStatusChange])

  return { busyAction, statusRegion, installFailure, clearInstallFailure, install, remove }
}
