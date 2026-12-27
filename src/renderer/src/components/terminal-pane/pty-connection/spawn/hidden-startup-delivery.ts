import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { ModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type HiddenStartupDelivery = {
  shouldDeclareHiddenAtSpawn: () => boolean
}

type HiddenStartupDeliverySession = PaneSessionBase &
  ModelRestoreNeededSubscription &
  HiddenStartupDelivery &
  Pick<
    ConnectPanePtySession,
    | 'hiddenDeliveryGateActive'
    | 'runtimeEnvironmentId'
    | 'hiddenDeliverySyncedPtyId'
    | 'releaseHiddenDeliveryClaim'
  >

export function bindHiddenStartupDelivery(session: HiddenStartupDeliverySession): void {
  // Declare hidden before spawn bytes so main answers startup queries from byte zero; remote-runtime streams never transit this gate.
  session.shouldDeclareHiddenAtSpawn = function (): boolean {
    return (
      session.hiddenDeliveryGateActive &&
      !session.runtimeEnvironmentId &&
      !session.disposed &&
      !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
    )
  }

  // Track hidden claims per PTY so reattach/restart cannot leave old IDs gated; reveal restores bytes main withheld after ingestion.
  session.hiddenDeliverySyncedPtyId = null
  session.releaseHiddenDeliveryClaim = null
  session.modelRestoreSubscribedPtyId = null
  session.unregisterModelRestoreNeeded = null
}
