import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeParts } from '../../parts/runtime-part-list'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  projectLocalAgentSessionTabs,
  type LocalAgentSessionTabs
} from './runtime-agent-overview-projection'

/** What Live Activities read from the runtime. */
export type LiveActivityRuntime = Pick<RuntimeParts['tabs'], 'onMobileSessionTabsChanged'> &
  Pick<RuntimeParts['chats'], 'restoreStructuredAgentSessionTabs'> & {
    readonly sessionTabsInventory: Pick<
      RuntimeParts['tabs']['sessionTabsInventory'],
      'listInventory'
    >
    projectLocalAgentSessionTabs(frame: RuntimeMobileSessionTabsResult): LocalAgentSessionTabs
  }

export function liveActivityRuntime(
  runtime: Pick<OrcaRuntimeService, 'parts'>
): LiveActivityRuntime {
  return {
    onMobileSessionTabsChanged: (...args) => runtime.parts.tabs.onMobileSessionTabsChanged(...args),
    restoreStructuredAgentSessionTabs: () =>
      runtime.parts.chats.restoreStructuredAgentSessionTabs(),
    sessionTabsInventory: {
      listInventory: (...args) => runtime.parts.tabs.sessionTabsInventory.listInventory(...args)
    },
    projectLocalAgentSessionTabs: (frame) => projectLocalAgentSessionTabs(runtime.parts, frame)
  }
}
