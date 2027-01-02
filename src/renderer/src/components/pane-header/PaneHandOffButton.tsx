import { MessageSquarePlus } from 'lucide-react'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { Translate } from '@/i18n/use-translate'
import type { PaneHeaderSurface } from './PaneHeaderButtons'
import { paneControl } from './PaneActionButton'

export function paneHandOffAction(
  t: Translate,
  surface: PaneHeaderSurface,
  onHandOff: () => void,
  disabled?: boolean
) {
  return paneControl('hand_off', {
    label: t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand Off to Agent'),
    icon: <MessageSquarePlus />,
    disabled,
    run: () => {
      track('pane_header_hand_off_clicked', { surface })
      onHandOff()
    }
  })
}
