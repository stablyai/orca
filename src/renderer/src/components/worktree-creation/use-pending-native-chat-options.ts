import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useNewChatOptionSnapshot } from '@/components/native-chat/session/options/structured/use-new-chat-option-snapshot'
import { encodeStructuredAgentSessionOptionValue } from '../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
import {
  pendingCreationChatAgent,
  pendingCreationChatOptions,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { rememberChosenModel } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import { usePendingNativeChatHarnessSwitch } from './use-pending-native-chat-harness-switch'
import type { SessionOptionsSurface } from '../../../../shared/native-chat/input/native-chat-session-options'

export function usePendingNativeChatOptions(
  entry: PendingWorktreeCreation | undefined,
  executionHostId: string | undefined,
  worktreeId: string | undefined
) {
  const agent = pendingCreationChatAgent(entry)
  const creationId = entry?.creationId
  const { target, snapshot, demandModelCatalog } = useNewChatOptionSnapshot({
    scope: creating,
    creationId,
    agent,
    picks: pendingCreationChatOptions(entry),
    executionHostId,
    worktreeId,
    locked: entry?.chatInputHandedOff === true
  })
  const surface = useMemo<SessionOptionsSurface>(
    () => ({
      getSnapshot: () => snapshot,
      demandModelCatalog,
      setOption: async (id, value) => {
        const store = useAppStore.getState()
        const current = creationId ? store.pendingWorktreeCreations[creationId] : undefined
        const encoded = encodeStructuredAgentSessionOptionValue(id, value)
        if (
          current &&
          current.status === 'creating' &&
          !current.chatInputHandedOff &&
          pendingCreationChatAgent(current) === agent &&
          encoded !== null &&
          snapshot.some((option) => option.id === id && option.settable)
        ) {
          if (current.chatLaunchPick) {
            store.updatePendingWorktreeCreation(current.creationId, {
              chatLaunchPick: {
                agent: current.chatLaunchPick.agent,
                options: { ...current.chatLaunchPick.options, [id]: encoded }
              }
            })
          } else {
            store.updatePendingWorktreeCreation(current.creationId, {
              chatSessionOptions: { [id]: encoded }
            })
          }
          if (agent && target && (id === 'model' || id === 'effort')) {
            const model = picks?.model ?? launchSeed?.model
            rememberChosenModel(
              target,
              agent,
              { ...(model ? { model } : {}), [id]: encoded },
              current.creationId
            )
          }
        }
        return { snapshot }
      },
      invokeAction: async () => ({ snapshot }),
      subscribe: () => () => {}
    }),
    [agent, creating, creationId, demandModelCatalog, launchSeed, picks, snapshot, target]
  )
  const harnessSwitch = usePendingNativeChatHarnessSwitch(entry, target, worktreeId)
  return { surface, snapshot, harnessSwitch }
}
