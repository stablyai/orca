import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeTargetForInstallation } from '@/runtime/hosts/selection/runtime-target-for-installation'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { showChatOpenUnavailable } from './chat-open-failure-toast'
import type { StructuredSessionOpenFeedback } from './activate-ai-vault-structured-session'
import { structuredSessionOpenFeedbackText } from './structured-session-open-feedback-text'
import { openOrchestrationDispatch } from './open-agent-message-sender'

// A link that is gone or cannot open here says so in a short notice, not as an error.
// A chat that does not open shows the shared chat open toast.
const notice: StructuredSessionOpenFeedback = {
  unavailable: (agent, context) => showChatOpenUnavailable(context, agent),
  gone: () => toast.info(structuredSessionOpenFeedbackText.gone()),
  hostCannotOpen: () => toast.info(structuredSessionOpenFeedbackText.hostCannotOpen()),
  notLocated: (agent) => toast.info(structuredSessionOpenFeedbackText.notLocated(agent))
}

/** Opens a chat or terminal by its address on the host this window reaches it through. */
export function openOrcaAddress(
  host: RuntimeClientTarget,
  address: string,
  label: string
): Promise<boolean> {
  return openOrchestrationDispatch(address, label, host, { open: notice })
}

/** Opens a chat or terminal by its address on the Orca with this verified installation id; without
 *  one, or when several hosts claim it, says so and opens nothing. */
export async function openOnOrcaHost(
  installationId: string | undefined,
  address: string,
  label: string
): Promise<void> {
  const host = installationId
    ? runtimeTargetForInstallation(useAppStore.getState(), readRuntimeStatuses(), installationId)
    : 'unsure'
  if (host === 'unsure') {
    toast.info(
      translate(
        'components.native-chat.agentMessage.hostUnconfirmed',
        "Orca can't confirm which computer {{name}} is on. Open it from the sidebar.",
        { name: label }
      )
    )
    return
  }
  if (!host) {
    toast.info(
      translate(
        'components.native-chat.agentMessage.hostNotConnected',
        '{{name}} is on a host this window is not connected to.',
        { name: label }
      )
    )
    return
  }
  await openOrcaAddress(host, address, label)
}
