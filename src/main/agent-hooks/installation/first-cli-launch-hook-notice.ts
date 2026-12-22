import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  failedAgentHooks,
  isAgentStatusHooksEnabled,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { nativeChatPreferenceFor } from '../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type NoticeSettings = NonNullable<AgentStatusHooksSettings> &
  Partial<
    Pick<GlobalSettings, 'agentHookAdmission' | 'agentDefaultSurface' | 'nativeChatProviders'>
  >

export type FirstCliLaunchStore = {
  getSettings: () => NoticeSettings
}

type Send = (notice: AgentHookNotice) => unknown

/** Call when a desktop Settings edit that installed or removed hooks commits; the returned step takes its result. */
export function noteAgentHookSettingsEdit(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings,
  explicitlyEnabledHooks = false
): (statuses: readonly AgentHookInstallStatus[], send: Send) => Promise<void> {
  const on = isAgentStatusHooksEnabled(after)
  const master = on !== isAgentStatusHooksEnabled(before) && (explicitlyEnabledHooks || !on)
  return async (statuses, send) => {
    const current = store.getSettings()
    const edited = statuses.filter(
      ({ agent, state }) =>
        state !== 'skipped' &&
        (master ||
          (nativeChatPreferenceFor(before, agent) && !nativeChatPreferenceFor(current, agent)))
    )
    if (edited.length) {
      const wanted = { enabled: on || !master, origin: master ? 'master' : 'surface' } as const
      const agents = edited.map(({ agent }) => agent)
      send({
        kind: 'settled',
        agents,
        failed: failedAgentHooks(current, edited, wanted),
        ...wanted
      })
    }
  }
}
