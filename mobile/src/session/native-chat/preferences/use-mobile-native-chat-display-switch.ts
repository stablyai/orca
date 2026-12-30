import type { GlobalSettings } from '../../../../../src/shared/settings/global-settings-types'
import { defineHostQuery, useHostQuery } from '../../../query/host-query'
import { useHostSettingsChangeSignal } from '../../../query/settings-change-signal'
import { settingsSignal } from '../../../query/settings-query-signal'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  nativeChatBareGitHubReferencesRead,
  nativeChatTurnDiffsRead
} from './mobile-native-chat-host-preference-operations'

const PAIRED_HOST = { exec: 'local' } as const
const NO_INPUT = {}

/** A yes/no chat display setting the paired desktop owns; on unless it says off. */
function displaySwitch(
  family: string,
  setting: keyof GlobalSettings,
  read: Pick<typeof nativeChatTurnDiffsRead, 'request' | 'interpret'>
) {
  // A host without settingsChanged gets a reread on every mount and foreground, behind the cached copy.
  return defineHostQuery({
    family,
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 30 * 60_000,
    signal: settingsSignal([setting]),
    fetch: async (client, _target, _input: typeof NO_INPUT) => {
      const reply = read.interpret(await read.request(client))
      // Failing keeps the cached answer but leaves it stale, so the next foreground or reconnect rereads.
      if (!reply.accepted) {
        throw new Error('Chat display settings unavailable')
      }
      // Older hosts omit the setting, which means on.
      return reply.value ?? true
    }
  })
}

/** Whether chat shows each turn's changed files. */
export const TURN_DIFFS_SWITCH = displaySwitch(
  'settings.nativeChatTurnDiffs',
  'nativeChatTurnDiffSummary',
  nativeChatTurnDiffsRead
)

/** Whether chat links bare `#123`. */
export const BARE_GITHUB_REFERENCES_SWITCH = displaySwitch(
  'settings.nativeChatBareGitHubReferences',
  'nativeChatLinkBareGitHubReferences',
  nativeChatBareGitHubReferencesRead
)

export function useMobileNativeChatDisplaySwitch(
  query: ReturnType<typeof displaySwitch>,
  { hostId, pairedHostClient }: { hostId: string; pairedHostClient: RpcClient | null },
  active: boolean
): boolean {
  const signalled = useHostSettingsChangeSignal(hostId, active ? pairedHostClient : null)
  const { data } = useHostQuery(
    query,
    { hostId, client: pairedHostClient },
    PAIRED_HOST,
    NO_INPUT,
    { enabled: active, staleTime: signalled ? Infinity : undefined }
  )
  return data ?? true
}
