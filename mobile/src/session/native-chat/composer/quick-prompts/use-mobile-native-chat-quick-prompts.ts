import { useCallback, useMemo } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useQuickCommands } from '../../../../terminal/quick-commands/use-quick-commands'
import { captureMobileNativeChatTextDestination } from '../drafts/mobile-native-chat-draft-inputs'
import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'
import { quickPromptChips } from './quick-prompt-chips'
import { placeQuickPromptText } from './quick-prompt-text-placement'

export function useMobileNativeChatQuickPrompts({
  scope,
  client,
  hostId,
  worktreeId,
  repoId,
  enabled
}: {
  scope: string | null
  client: RpcClient | null
  hostId: string
  worktreeId: string
  repoId: string | null
  enabled: boolean
}) {
  const { commands, ready } = useQuickCommands({ client, hostId, enabled })
  const chips = useMemo(() => quickPromptChips(commands, repoId), [commands, repoId])
  const insert = useCallback(
    async (prompt: string) => {
      // Taken at the tap: switching chats while the draft loads unregisters this chat's field.
      const destination = scope ? captureMobileNativeChatTextDestination(scope) : undefined
      // A write before the saved draft is in outranks it, losing what the owner typed.
      if (!destination || !(await loadMobileNativeChatDrafts(hostId, worktreeId))) {
        return
      }
      destination.insert(prompt, placeQuickPromptText)
    },
    [scope, hostId, worktreeId]
  )
  return { commands, chips, ready, insert }
}
