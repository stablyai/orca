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
  executionHostId,
  enabled
}: {
  scope: string | null
  client: RpcClient | null
  hostId: string
  worktreeId: string
  repoId: string | null
  executionHostId: string | null
  enabled: boolean
}) {
  const { commands, projectSetups, ready } = useQuickCommands({
    client,
    hostId,
    enabled,
    readProjectSetups: repoId !== null
  })
  const chips = useMemo(
    () => quickPromptChips(commands, { repoId, executionHostId, projectSetups }),
    [commands, repoId, executionHostId, projectSetups]
  )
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
