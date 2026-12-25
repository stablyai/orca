import type { ModelRestoreNeededSubscriptionSession } from './model-restore-needed-subscription'
import type { ForegroundOutputRefresh } from './foreground-output-refresh'
import type { PaneSideEffectFacts } from './pane-side-effect-facts'
import type { HiddenGraphicsDeliverySession } from './hidden-graphics-delivery'
import type { HiddenOutputFloodRepaint } from '../output-restore/hidden-output-flood-repaint'
import type { NativeWindowsPanePolicy } from '../emulation/native-windows-pane-policy'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type ForegroundOutputRefreshSession = ModelRestoreNeededSubscriptionSession &
  ForegroundOutputRefresh &
  PaneSideEffectFacts &
  HiddenGraphicsDeliverySession &
  HiddenOutputFloodRepaint &
  NativeWindowsPanePolicy &
  Pick<
    ConnectPanePtySession,
    | 'mainSideEffectAuthority'
    | 'requestHiddenOutputRestoreIfNeeded'
    | 'canUseHiddenOutputSnapshot'
    | 'foregroundImmediateBudget'
    | 'manager'
    | 'lastInteractiveRedrawInputAt'
    | 'inputEchoDelay'
    | 'foregroundRendererRiskOutputPrefersRenderRefresh'
  >
