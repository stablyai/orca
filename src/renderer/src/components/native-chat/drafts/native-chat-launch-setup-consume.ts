import { notifyScope } from './native-chat-composer-draft-memory'
import { launchDraftSource } from './native-chat-launch-draft-source'

/** A launch from the setup submenu consumes its authored options, as it consumes the prompt. */
export function consumeLaunchSetupOptions(scope: string, slot = ''): void {
  if (launchDraftSource(scope)?.options?.delete(slot)) {
    notifyScope(scope)
  }
}
