import { webContents } from 'electron'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { lookupWindowRelayChannel } from '#shared/backend/backend-window-relay-channels'
import { windowOfSender } from '../../window/app-window-registry'
import { sendToAllFullWindows, sendToSenderWindow } from '../../window/app-window-routing'
import { noteMoveMessage } from './backend-wsl-move-windows'

/** The reason a relay message could not reach its window; null once it was sent. */
export function refusedWindowRelaySend(
  parsed: Extract<BackendRuntimeCoreIpcHostParams, { op: 'send' }>
): string | null {
  if (parsed.senderId === null) {
    return lookupWindowRelayChannel(parsed.channel)?.kind === 'new-broadcast'
      ? sendToAllFullWindows(parsed.channel, ...parsed.args) > 0
        ? null
        : 'no-full-window'
      : 'missing-sender'
  }
  const target = webContents.fromId(parsed.senderId)
  if (!target) {
    return 'missing-webcontents'
  }
  if (target.isDestroyed()) {
    return 'destroyed-webcontents'
  }
  if (windowOfSender(target)?.trust !== 'full') {
    return 'non-full-window'
  }
  if (!sendToSenderWindow(target, parsed.channel, ...parsed.args)) {
    return 'send-failed'
  }
  noteMoveMessage(target, parsed.channel, parsed.args[0])
  return null
}
