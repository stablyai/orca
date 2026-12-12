import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withoutSessionTabs } from '../../../../../shared/remote-runtime/session-graph/session-tabs-without'

/** A desktop's tab on a file or page of one of its servers is for its phone, which reaches that server
 *  through the desktop. Another runtime would route it here, and in a pairing cycle it is that runtime's
 *  own tab coming back to it (#33424, #36386). */
export function projectSessionTabFileHosts(
  payload: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined
): RuntimeMobileSessionTabsResult {
  const hosted = new Set(
    payload.tabs.filter((tab) => 'hostRuntimeEnvironmentId' in tab).map((tab) => tab.id)
  )
  if (hosted.size === 0) {
    return payload
  }
  const stripped = {
    ...payload,
    tabs: payload.tabs.map((tab) => {
      if (!('hostRuntimeEnvironmentId' in tab)) {
        return tab
      }
      const { hostRuntimeEnvironmentId: _host, ...served } = tab
      return served
    })
  }
  if (clientKind !== 'runtime') {
    return stripped
  }
  // A relayed WSL host's page plays here; its row is the host's, but only this desktop knows its sound.
  const sound: NonNullable<RuntimeMobileSessionTabsResult['hostedBrowserSound']> = {}
  for (const tab of payload.tabs) {
    if (
      tab.type === 'browser' &&
      tab.browserPageId &&
      hosted.has(tab.id) &&
      (tab.audible || tab.audioMuted)
    ) {
      sound[tab.browserPageId] = {
        ...(tab.audible ? { audible: true as const } : {}),
        ...(tab.audioMuted ? { audioMuted: true as const } : {})
      }
    }
  }
  const projected = withoutSessionTabs(stripped, hosted)
  return Object.keys(sound).length > 0 ? { ...projected, hostedBrowserSound: sound } : projected
}
