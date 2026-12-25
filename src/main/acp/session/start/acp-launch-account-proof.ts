import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionLaunchAccountProof } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'

export function acpLaunchAccountProof(
  launch: AcpStructuredLaunch,
  kept: AcpStructuredConnection['kept'],
  keptAccountKey?: string
): AgentSessionLaunchAccountProof {
  const launchHome = launch.spec.account.recordsLaunchHome ? launch.accountHome : undefined
  const movedHome = launch.launchedAccountHome
  const moved = movedHome ? { movedAccountHome: movedHome } : {}
  return kept
    ? {
        kind: 'kept',
        ...(launch.spec.launchAccount && keptAccountKey !== undefined ? { keptAccountKey } : {})
      }
    : launchHome && !isLegacyAgentSessionAccountHome(launchHome)
      ? {
          kind: 'fresh',
          route: launchHome.locator.kind === 'managed' ? 'managed' : 'system',
          accountHome: launchHome,
          ...(launchHome.locator.kind === 'managed'
            ? { accountId: launchHome.locator.managedProfileId }
            : {}),
          ...moved
        }
      : launchHome
        ? { kind: 'fresh', route: 'unknown', accountHome: launchHome, ...moved }
        : { kind: 'untracked', ...moved }
}
