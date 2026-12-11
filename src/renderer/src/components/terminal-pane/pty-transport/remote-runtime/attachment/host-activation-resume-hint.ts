// A user's open of a mirrored pane carries the conversation this client saved for it (#9827), so a
// host that lost its own record still resumes it.
// Why no capability gate: every shipped host parses session.tabs.activate with a non-strict
// z.object, so an older host strips the field and opens as before. A gate would also miss the
// reported case: after a reboot the user's open is the first contact with a stopped distro, so no
// status is cached yet.

import type { PaneResumeHint } from '../../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import type { TabActivationIntent } from '../../../../../../../shared/workspace-layout/tab-groups/tab-activation-intent'

export function hostActivationResumeHintParams(
  intent: TabActivationIntent,
  readHint: (() => PaneResumeHint | undefined) | undefined
): { resumeHint?: PaneResumeHint } {
  // Why user only: an automatic probe must never start an agent the user did not open.
  if (intent !== 'user' || !readHint) {
    return {}
  }
  const resumeHint = readHint()
  return resumeHint ? { resumeHint } : {}
}
