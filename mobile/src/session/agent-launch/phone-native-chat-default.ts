import { loadPhoneAgentSurface } from '../../storage/session-view-preferences'
import { nativeChatDefaultsOf } from './mobile-agent-launch-queries'

/** agent.launch's nativeChatDefault: what this phone's Settings show, else the host's choice (undefined),
 *  else chats on a headless host nobody set one on. */
export async function phoneNativeChatDefault(hostSettings: unknown): Promise<boolean | undefined> {
  const surface = await loadPhoneAgentSurface()
  if (surface !== null) {
    return surface === 'chat'
  }
  return nativeChatDefaultsOf(hostSettings) === null ? true : undefined
}
