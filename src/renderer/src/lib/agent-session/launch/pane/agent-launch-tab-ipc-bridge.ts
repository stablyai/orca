import type { AgentLaunchTabPublishRequest } from '../../../../../../shared/agent-launch/contracts/agent-launch-tab-publication'
import { publishAgentLaunchTab } from '@/lib/agent-session/launch/pane/agent-launch-tab-publication'
import { applyAgentLaunchPaneVerdict } from '@/lib/agent-session/launch/pane/agent-launch-pane-verdict-application'
import { keepAgentLaunchTabMainWrote } from '@/lib/agent-session/launch/pane/agent-launch-tab-main-written'
import { createPasteReadinessTimeoutNotice } from '@/lib/agent-session/launch/prompt/launch-agent-paste-timeout-notice'
import { afterLayoutFrame } from '@/runtime/workspace-layout/frames/layout-frame-position'

function replyToPublish(request: AgentLaunchTabPublishRequest): void {
  try {
    window.api.ui.replyAgentLaunchTabPublish({
      requestId: request.requestId,
      ...(request.shownByMain
        ? keepAgentLaunchTabMainWrote(request)
        : publishAgentLaunchTab(request))
    })
  } catch (error) {
    window.api.ui.replyAgentLaunchTabPublish({
      requestId: request.requestId,
      error: error instanceof Error ? error.message : 'agent_launch_tab_publish_failed'
    })
  }
}

export function registerAgentLaunchTabIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onPublishAgentLaunchTab((request) =>
      // A tab main wrote is kept once this window holds the frame that draws it.
      request.shownByMain
        ? afterLayoutFrame(request.shownByMain.frameSeq, () => replyToPublish(request))
        : replyToPublish(request)
    ),
    window.api.ui.onAgentLaunchPaneVerdict(applyAgentLaunchPaneVerdict),
    // Text main was to put into this window's agent never landed: the notice its own pane shows.
    window.api.ui.onStartupDraftNotPasted((event) =>
      createPasteReadinessTimeoutNotice({
        ...event,
        submitted: event.submitted === true
      }).onTimeout()
    )
  )
}
