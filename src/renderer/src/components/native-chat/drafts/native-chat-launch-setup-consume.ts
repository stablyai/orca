import type { AgentPickerDraft } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { notifyScope } from './native-chat-composer-draft-memory'
import { launchDraftSource } from './native-chat-launch-draft-source'

/** A launch consumes the options it accepted, never an edit authored while it was pending. */
export function consumeLaunchSetupOptions(
  scope: string,
  slot = '',
  accepted?: AgentPickerDraft
): void {
  const options = launchDraftSource(scope)?.options
  if (!options || (accepted && options.get(slot)?.draft !== accepted)) {
    return
  }
  if (options.delete(slot)) {
    notifyScope(scope)
  }
}
