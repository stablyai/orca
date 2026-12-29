import React from 'react'
import { Unplug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { sshConnectingLabel, sshConnectVerb } from '@/ssh/ssh-connect-verb'
import { toastSshConnectFailure } from '@/ssh/ssh-connect-failure-toast'
import { trackSshConnect, useSshConnectInFlight } from '@/ssh/ssh-connect-in-flight'
import { isConnectingSshStatus } from '@/ssh/ssh-connection-recoverability'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import { STATUS_LABELS } from '../../settings/ssh/targets/SshTargetCard'

async function connect(targetId: string): Promise<void> {
  try {
    await trackSshConnect(targetId, window.api.ssh.connect({ targetId }))
  } catch (error) {
    toastSshConnectFailure(
      targetId,
      error,
      translate(
        'auto.components.sidebar.WorktreeCardSshHostControl.connectFailed',
        'SSH connection failed'
      )
    )
  }
}

export function SshPortsDisconnectedView({
  targetId,
  status,
  children
}: {
  targetId: string
  status: SshConnectionStatus
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const inFlight = useSshConnectInFlight(targetId)
  const targetRemoved = useAppStoreFields(
    ['sshTargetLabels', 'removedSshTargetLabels', 'sshTargetsHydrated'],
    (s) =>
      s.removedSshTargetLabels.has(targetId) ||
      (s.sshTargetsHydrated && !s.sshTargetLabels.has(targetId))
  )
  const connecting = inFlight || isConnectingSshStatus(status)
  return (
    <div className="flex flex-col items-center justify-center-safe h-full overflow-y-auto scrollbar-sleek px-4 py-4 text-center text-muted-foreground">
      <Unplug size={32} className="mb-3 opacity-50" />
      <p className="text-sm font-medium">
        {targetRemoved
          ? t(
              'auto.components.terminal.pane.TerminalSshReconnectOverlay.removedTitle',
              'SSH host removed'
            )
          : status === 'reconnecting'
            ? t('auto.components.right.sidebar.PortsPanel.a2f1a47f42', 'SSH connection lost')
            : t(
                'auto.components.terminal.pane.TerminalSshReconnectOverlay.title',
                'SSH connection required'
              )}
      </p>
      {targetRemoved ? null : (
        <>
          <p className="text-xs mt-1">
            {status === 'reconnecting'
              ? t('auto.components.right.sidebar.PortsPanel.d4c3cd679c', 'Reconnecting...')
              : STATUS_LABELS[status]}
          </p>
          <Button
            size="sm"
            className="mt-3"
            disabled={connecting}
            onClick={() => void connect(targetId)}
          >
            {connecting ? <LoadingSpinner className="size-3.5" /> : null}
            {connecting ? sshConnectingLabel(t) : sshConnectVerb(status, t)}
          </Button>
        </>
      )}
      {children}
    </div>
  )
}
