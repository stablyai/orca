import { defineHostQuery, useHostQuery } from '../../../query/host-query'
import { useHostSettingsChangeSignal } from '../../../query/settings-change-signal'
import { settingsSignal } from '../../../query/settings-query-signal'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { nativeChatBareGitHubReferencesRead } from './mobile-native-chat-host-preference-operations'

const PAIRED_HOST = { exec: 'local' } as const
const NO_INPUT = {}

// A host without settingsChanged gets a reread on every mount and foreground, behind the cached copy.
const bareGitHubReferencesQuery = defineHostQuery({
  family: 'settings.nativeChatBareGitHubReferences',
  staleTime: 0,
  refetchOnWindowFocus: true,
  gcTime: 30 * 60_000,
  signal: settingsSignal(['nativeChatLinkBareGitHubReferences']),
  fetch: async (client, _target, _input: typeof NO_INPUT) => {
    const reply = nativeChatBareGitHubReferencesRead.interpret(
      await nativeChatBareGitHubReferencesRead.request(client)
    )
    // Failing keeps the cached answer but leaves it stale, so the next foreground or reconnect rereads.
    if (!reply.accepted) {
      throw new Error('Chat link settings unavailable')
    }
    // Older hosts omit the setting, which means on.
    return reply.value ?? true
  }
})

/** Whether the paired desktop links bare `#123` in chat: the desktop owns this display setting. */
export function useMobileBareGitHubReferences(
  { hostId, pairedHostClient }: { hostId: string; pairedHostClient: RpcClient | null },
  active: boolean
): boolean {
  const signalled = useHostSettingsChangeSignal(hostId, active ? pairedHostClient : null)
  const { data } = useHostQuery(
    bareGitHubReferencesQuery,
    { hostId, client: pairedHostClient },
    PAIRED_HOST,
    NO_INPUT,
    { enabled: active, staleTime: signalled ? Infinity : undefined }
  )
  return data ?? true
}
