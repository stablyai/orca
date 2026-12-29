import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { shallow } from '@/store/shallow'
import { threadSurface } from '../thread-surface'
import { useUnifiedThreads } from './unified-threads-store'

/** A menu can outlive the conversation that occupied its pane. */
export function captureThreadMenuTarget(paneKey: string) {
  const { actions, records } = useUnifiedThreads.getState()
  const before = records.get(paneKey)
  const surface = before && threadSurface(paneKey, before)
  const profile = useAppStore.getState().activeOrcaProfileId
  const readEntry = () => {
    const statuses = useAppStore.getState().agentStatusByPaneKey
    return statuses.get(paneKey) ?? statuses.projection.row(paneKey)?.entry
  }
  const entry = readEntry()
  return {
    run(action: () => void) {
      const state = useUnifiedThreads.getState()
      const row = state.records.get(paneKey)
      const live = readEntry()
      if (
        useAppStore.getState().activeOrcaProfileId !== profile ||
        state.actions !== actions ||
        !shallow(surface, row && threadSurface(paneKey, row)) ||
        entry?.providerSession?.id !== live?.providerSession?.id ||
        entry?.turnStartedAt !== live?.turnStartedAt ||
        (!entry?.turnStartedAt && entry?.stateStartedAt !== live?.stateStartedAt) ||
        row?.key !== before?.key ||
        row?.turn !== before?.turn ||
        (!before?.turn && row?.at !== before?.at) ||
        row?.boundPane !== before?.boundPane ||
        row?.completionAt !== before?.completionAt
      ) {
        toast.error(translate('threads.changed', 'The thread changed. Try again.'))
        return
      }
      action()
    }
  }
}
