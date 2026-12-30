import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import { useMobileNativeChatFileSearch } from './use-mobile-native-chat-file-search'
import { useMobileNativeChatSkills } from '../skills/use-mobile-native-chat-skills'

/** The workspace's files for `@` and its disk-scanned skills for `/` and `$`. */
export function useMobileNativeChatWorkspaceCatalog(
  scope: {
    hostId: string
    client: RpcClient | null
    worktreeId: string
    agentSessionHostSupport?: Pick<
      StructuredAgentSessionHostSupport,
      'discoverWorkspaceSkills' | 'discoverCompactSkills'
    > | null
  },
  agent: string | null
): ReturnType<typeof useMobileNativeChatFileSearch> & ReturnType<typeof useMobileNativeChatSkills> {
  const { hostId, client, worktreeId } = scope
  const files = useMobileNativeChatFileSearch({ client, worktreeId })
  const skills = useMobileNativeChatSkills({
    hostId,
    client,
    worktreeId,
    agent,
    supported: scope.agentSessionHostSupport
      ? scope.agentSessionHostSupport.discoverWorkspaceSkills === true
      : null,
    compact: scope.agentSessionHostSupport?.discoverCompactSkills === true
  })
  return { ...files, ...skills }
}
