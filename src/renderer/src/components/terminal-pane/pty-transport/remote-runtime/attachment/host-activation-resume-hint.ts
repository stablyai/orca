// A user's open of a mirrored pane carries the conversation this client saved for it (#9827), so a
// host that lost its own record still resumes it. Only advertising hosts get it: older ones strip it.

import { runtimeEnvironmentSupportsCapabilities } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY } from '../../../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { PaneResumeHint } from '../../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import type { TabActivationIntent } from '../../../../../../../shared/workspace-layout/tab-groups/tab-activation-intent'

export async function hostActivationResumeHintParams(
  environmentId: string,
  intent: TabActivationIntent,
  readHint: (() => PaneResumeHint | undefined) | undefined,
  timeoutMs?: number
): Promise<{ resumeHint?: PaneResumeHint }> {
  // Why user only: an automatic probe must never start an agent the user did not open.
  if (intent !== 'user' || !readHint) {
    return {}
  }
  const resumeHint = readHint()
  if (!resumeHint) {
    return {}
  }
  const cap = SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY
  // Why cache first: the open must not wait on a probe; an absent optional cap keeps the cache.
  const supported =
    readCachedRuntimeEnvironmentCapability(environmentId, cap) ??
    (await runtimeEnvironmentSupportsCapabilities(environmentId, [cap], timeoutMs, [cap])
      .then(([ok]) => ok === true)
      .catch(() => false))
  return supported ? { resumeHint } : {}
}
