import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { PaneTopWarningBanner } from '../../appearance/pane-top-banner/PaneTopWarningBanner'
import { useManualRecoveryOffer } from './manual-recovery-offer'
import { reconnectCappedTerminalPane } from './terminal-pane-recovery'

/** Shown on a pane whose automatic recovery reached its cap, so the frozen terminal has a way out. */
export function ManualRecoveryBanner({
  tabId,
  leafId
}: {
  tabId: string
  leafId: string
}): React.JSX.Element | null {
  const instanceId = useManualRecoveryOffer(makePaneKey(tabId, leafId))
  // Why a child: an offer made after a withdrawn one must not open on the old outcome.
  return instanceId === undefined ? null : (
    <OfferedReconnectBanner key={instanceId} instanceId={instanceId} />
  )
}

function OfferedReconnectBanner({ instanceId }: { instanceId: number }): React.JSX.Element {
  const t = useTranslate()
  const [phase, setPhase] = useState<'offered' | 'reconnecting' | 'failed'>('offered')
  const reconnect = async (): Promise<void> => {
    setPhase('reconnecting')
    setPhase((await reconnectCappedTerminalPane(instanceId)) ? 'offered' : 'failed')
  }
  return (
    <PaneTopWarningBanner
      title={t('terminal.manualRecoveryBanner.title', 'This terminal stopped responding')}
      body={
        phase === 'failed'
          ? t(
              'auto.components.terminal.pane.TerminalErrorToast.retryUnavailable',
              'Retry could not reconnect yet. Try again shortly.'
            )
          : t(
              'terminal.manualRecoveryBanner.body',
              'Orca already reconnected it several times in the last few minutes.'
            )
      }
      primaryAction={
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={phase === 'reconnecting'}
          onClick={() => void reconnect()}
        >
          {t(
            'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.reconnectButton',
            'Reconnect'
          )}
        </Button>
      }
    />
  )
}
