import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS } from '../../native-chat/agent-model-catalog/agent-model-catalog-listing-waiters'
import { workspaceMayOverrideDefaultModel } from '../../native-chat/agent-model-catalog/agent-project-model-override'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { AcpStructuredOptions } from './acp-structured-options'

export async function acpOptionsForLaunch(
  launch: Pick<AcpStructuredLaunch, 'cwd' | 'accountHome' | 'release'> & {
    spec: Pick<AcpLaunchSpec, 'agent' | 'dialect'>
  },
  signal?: AbortSignal
): Promise<AcpStructuredOptions> {
  const { agent, dialect } = launch.spec
  if (agent !== 'droid') {
    return new AcpStructuredOptions(dialect)
  }
  try {
    throwIfSignalAborted(signal)
    // A project file may disappear before the catalog checks again at save time.
    const check = workspaceMayOverrideDefaultModel({
      agent,
      workspacePath: launch.cwd,
      accountHomePath: agentSessionAccountHomePath(launch.accountHome ?? null)
    })
    // A slow or unreadable workspace can withhold the default without blocking the chat.
    const projectOverride = await waitForPromiseWithSignal(
      withTimeout(check, AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS, true),
      signal
    )
    throwIfSignalAborted(signal)
    return new AcpStructuredOptions(dialect, projectOverride)
  } catch (error) {
    void launch.release?.().catch(() => undefined)
    throw new AgentSessionPreSpawnError(error)
  }
}
