import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { CliInstallStatus } from '#shared/cli/cli-install-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatCliUserFacingDetail } from '@/lib/cli/cli-user-facing-detail'

type WslCliAction = 'install' | 'remove'

type WslCliActionSteps = {
  run: () => Promise<CliInstallStatus>
  doneState: CliInstallStatus['state']
  doneText: (t: Translate, commandName: string) => string
  failedText: (t: Translate, commandName: string) => string
}

const WSL_CLI_ACTIONS: Record<WslCliAction, WslCliActionSteps> = {
  install: {
    run: () => window.api.cli.installWsl(),
    doneState: 'installed',
    doneText: (t, commandName) =>
      t(
        'auto.components.settings.WslCliRegistration.951536dda5',
        'Registered `{{value0}}` in WSL.',
        { value0: commandName }
      ),
    failedText: (t, commandName) =>
      t(
        'auto.components.settings.WslCliRegistration.6f91ad1333',
        'Failed to register `{{value0}}` in WSL.',
        { value0: commandName }
      )
  },
  remove: {
    run: () => window.api.cli.removeWsl(),
    doneState: 'not_installed',
    doneText: (t, commandName) =>
      t(
        'auto.components.settings.WslCliRegistration.89c7414cf5',
        'Removed `{{value0}}` from WSL.',
        { value0: commandName }
      ),
    failedText: (t, commandName) =>
      t(
        'auto.components.settings.WslCliRegistration.52d990420e',
        'Failed to remove `{{value0}}` from WSL.',
        { value0: commandName }
      )
  }
}

type WslCliRegistrationState = {
  status: CliInstallStatus | null
  commandName: string
  loading: boolean
  busyAction: WslCliAction | null
  statusRegion: React.JSX.Element
  refreshStatus: (wakeWslDistro?: boolean) => Promise<void>
  runAction: (action: WslCliAction) => Promise<void>
}

/** `onAnswered` runs when WSL answered an action, also when it refused; not when the call threw. */
export function useWslCliRegistration(
  available: boolean,
  onAnswered: () => void
): WslCliRegistrationState {
  const t = useTranslate()
  const [status, setStatus] = useState<CliInstallStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<WslCliAction | null>(null)
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    4000,
    'block text-xs text-status-success'
  )
  const mountedRef = useMountedRef()
  const commandName = status?.commandName ?? 'orca-ide'

  // Mount reads must not start a stopped distro; the refresh button is a user act that may.
  const refreshStatus = useCallback(
    async (wakeWslDistro = false): Promise<void> => {
      setLoading(true)
      try {
        const next = await window.api.cli.getWslInstallStatus(
          wakeWslDistro ? { wakeWslDistro: true } : undefined
        )
        if (mountedRef.current) {
          setStatus(next)
        }
      } catch (error) {
        if (mountedRef.current) {
          toast.error(
            error instanceof Error
              ? formatCliUserFacingDetail(error.message)
              : translate(
                  'auto.components.settings.WslCliRegistration.26b4b3b00f',
                  'Failed to load WSL CLI status.'
                )
          )
        }
      }
      if (mountedRef.current) {
        setLoading(false)
      }
    },
    [mountedRef]
  )

  useEffect(() => {
    if (available) {
      void refreshStatus()
    }
  }, [refreshStatus, available])

  const runAction = async (action: WslCliAction): Promise<void> => {
    const { run, doneState, doneText, failedText } = WSL_CLI_ACTIONS[action]
    clear()
    setBusyAction(action)
    try {
      const next = await run()
      if (mountedRef.current) {
        setStatus(next)
        onAnswered()
        if (next.state === doneState) {
          announce(doneText(t, next.commandName))
        } else {
          toast.error(formatCliUserFacingDetail(next.detail) || failedText(t, next.commandName))
        }
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          error instanceof Error
            ? formatCliUserFacingDetail(error.message)
            : failedText(t, commandName)
        )
      }
    }
    if (mountedRef.current) {
      setBusyAction(null)
    }
  }

  return { status, commandName, loading, busyAction, statusRegion, refreshStatus, runAction }
}
