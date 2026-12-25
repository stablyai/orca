import { shouldPreTrustAgentWorkspace } from '../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import { isUnifiedCursorVersion } from '../acp/launch/acp-minimum-versions'
import type { StructuredChatWorkspaceTrust } from '../agent-launch/trust/agent-workspace-trust-spawn'
import type { AcpStructuredLaunch } from '../acp/launch/acp-structured-launch-resolution'
import type { StructuredAgentLaunchPartResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition'

/** cursor-agent 2026.12.14+ exits with "Workspace Trust Required" unless ACP starts with `--trust`;
 *  pass it only when Agent Folder Trust pre-trusts this workspace. Unified 2.x builds are left as is
 *  because their `--trust` support is unverified. */
export function withCursorAcpWorkspaceTrust(
  part: StructuredAgentLaunchPartResolver<AcpStructuredLaunch>,
  trust: StructuredChatWorkspaceTrust | undefined
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  if (!trust) {
    return part
  }
  return async (basis, identity) => {
    const resolved = await part(basis, identity)
    const { args, prefixArgs, version } = resolved.launch
    if (
      (version && isUnifiedCursorVersion(version)) ||
      !shouldPreTrustAgentWorkspace(
        trust.workspaceTrustSettings()?.agentWorkspaceTrustEnabled,
        trust.workspaceTrustRepoDecision(basis.record.location)
      )
    ) {
      return resolved
    }
    return {
      ...resolved,
      launch: {
        ...resolved.launch,
        args: [...prefixArgs, '--trust', ...args.slice(prefixArgs.length)]
      }
    }
  }
}
