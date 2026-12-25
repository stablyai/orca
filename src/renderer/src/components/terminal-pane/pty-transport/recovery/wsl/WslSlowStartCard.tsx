import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { useTranslate } from '@/i18n/use-translate'
import { makePaneKey } from '../../../../../../../shared/workspace-layout/stable-pane-id'
import { RemoteRuntimeRecoveryCard } from '../../remote-runtime/recovery/RemoteRuntimeRecoveryCard'

const waitingPanes = createStore<Record<string, true>>(() => ({}))

window.api?.wsl?.onSlowStart?.(({ paneKey, waiting }) => {
  const { [paneKey]: known, ...rest } = waitingPanes.getState()
  if (waiting !== Boolean(known)) {
    waitingPanes.setState(waiting ? { ...rest, [paneKey]: true } : rest, true)
  }
})

/** On a pane whose terminal is held up by a slow WSL start; closing the pane ends the wait. */
export function WslSlowStartCard({
  tabId,
  leafId
}: {
  tabId: string
  leafId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const waiting = useStore(waitingPanes, (panes) => panes[makePaneKey(tabId, leafId)] === true)
  if (!waiting) {
    return null
  }
  return (
    <RemoteRuntimeRecoveryCard
      icon="retrying"
      title={t('components.terminalPane.wslSlowStart.waiting', 'Waiting for WSL…')}
      data={{ 'data-terminal-wsl-slow-start': '' }}
    />
  )
}
