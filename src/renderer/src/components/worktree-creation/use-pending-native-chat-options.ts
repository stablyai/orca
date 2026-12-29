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
import { switchesOnlyUltracode } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { SessionOptionsSurface } from '../../../../shared/native-chat/input/native-chat-session-options'

export function usePendingNativeChatOptions(
  entry: PendingWorktreeCreation | undefined,
  executionHostId: string | undefined,
  worktreeId: string | undefined
) {
  const agent = pendingCreationChatAgent(entry)
  const creationId = entry?.creationId
  const creating = entry?.status === 'creating'
  const { target, snapshot, demandModelCatalog, chosenModel } = useNewChatOptionSnapshot({
    scope: creationId,
    agent,
    picks: pendingCreationChatOptions(entry),
    executionHostId,
    worktreeId,
    locked: entry?.chatInputHandedOff === true
  })
  const surface = useMemo<SessionOptionsSurface>(
    () => ({
      getSnapshot: () => snapshot,
      admits: (id) => creating && snapshot.some((option) => option.id === id && option.settable),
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
            rememberChosenModel(
              target,
              agent,
              { ...(chosenModel ? { model: chosenModel } : {}), [id]: encoded },
              current.creationId,
              id === 'effort' &&
                switchesOnlyUltracode(
                  snapshot.find((option) => option.id === id),
                  encoded
                )
            )
          }
        }
        return { snapshot }
      },
      invokeAction: async () => ({ snapshot }),
      subscribe: () => () => {}
    }),
    [agent, chosenModel, creating, creationId, demandModelCatalog, snapshot, target]
  )
  const harnessSwitch = usePendingNativeChatHarnessSwitch(entry, target, worktreeId)
  return { surface, snapshot, harnessSwitch }
}
