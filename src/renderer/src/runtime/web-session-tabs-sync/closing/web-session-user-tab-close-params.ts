// Send force/replay close params only to advertising hosts.
import type { SessionTabCloseConsent } from '#shared/workspace-layout/client-views/session-tab-close'
import type { RuntimeSessionTabCloseReason } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import {
  SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

export async function userTabCloseParams(
  environmentId: string,
  args: SessionTabCloseConsent & { reason?: RuntimeSessionTabCloseReason; replay?: true }
): Promise<{
  reason: RuntimeSessionTabCloseReason | 'replay' | undefined
  force?: true
  pinConfirmed?: true
}> {
  // A replay is automatic: its probe must not start a WSL host again either.
  const background = args.replay === true
  // Why gated: an older host strips `force` and refuses the pinned tab exactly as before.
  const force =
    args.force === true &&
    (await runtimeEnvironmentSupportsCapability(
      environmentId,
      SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY,
      undefined,
      undefined,
      background
    ))
  // Only a user close carries `replay`. The mark is diagnostic, so an unanswered probe sends 'user'.
  const reason =
    args.replay === true &&
    (await runtimeEnvironmentSupportsCapability(
      environmentId,
      SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY,
      undefined,
      undefined,
      background
    ).catch(() => false))
      ? 'replay'
      : args.reason
  return {
    reason,
    ...(force ? { force: true } : {}),
    ...(args.pinConfirmed ? { pinConfirmed: true } : {})
  }
}
