import type { MobileRelayStatusDetail } from '#shared/remote-runtime/relay/mobile-relay-status'
import { mainProcessState as state } from '../main-process-state'
import { sendToAllFullWindows } from '../../window/app-window-routing'

export function getDesktopRelayStatus(): MobileRelayStatusDetail {
  return { ...state.core.desktopRelayStatus }
}

export function publishDesktopRelayStatusDetail({
  status,
  cellUrl,
  clockOffsetMs,
  reason
}: MobileRelayStatusDetail): void {
  state.core.desktopRelayStatus = {
    status,
    ...(cellUrl === undefined ? {} : { cellUrl }),
    ...(clockOffsetMs === undefined ? {} : { clockOffsetMs }),
    ...(reason === undefined ? {} : { reason })
  }
  sendToAllFullWindows('mobile:relayStatusChanged', getDesktopRelayStatus())
}

export function publishDesktopRelayStatus(
  status: MobileRelayStatusDetail['status'],
  cellUrl?: string,
  clockOffsetMs?: number,
  reason?: string
): void {
  publishDesktopRelayStatusDetail({ status, cellUrl, clockOffsetMs, reason })
}
