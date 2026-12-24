import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useChatLaunchOptions } from '@/components/native-chat/session/options/structured/use-chat-launch-options'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { structuredLaunchSeedOptions } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import {
  pendingCreationChatAgent,
  pendingCreationChatOptions,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { usePendingNativeChatHarnessSwitch } from './use-pending-native-chat-harness-switch'

export function usePendingNativeChatOptions(
  entry: PendingWorktreeCreation | undefined,
  executionHostId: string | undefined,
  worktreeId: string | undefined
) {
  const agent = pendingCreationChatAgent(entry)
  const creationId = entry?.creationId
  const settings = useAppStoreKey('settings')
  const launchSeed = useMemo(
    () =>
      executionHostId === LOCAL_EXECUTION_HOST_ID && agent
        ? structuredLaunchSeedOptions(settings, agent, 'chat')
        : undefined,
    [agent, settings, executionHostId]
  )
  const onPick = useCallback(
    (id: string, encoded: string) => {
      const current = creationId
        ? useAppStore.getState().pendingWorktreeCreations[creationId]
        : undefined
      if (
        !current ||
        current.status !== 'creating' ||
        current.chatInputHandedOff ||
        pendingCreationChatAgent(current) !== agent
      ) {
        return
      }
      if (current.chatLaunchPick) {
        appStoreActions.updatePendingWorktreeCreation(current.creationId, {
          chatLaunchPick: {
            agent: current.chatLaunchPick.agent,
            options: { ...current.chatLaunchPick.options, [id]: encoded }
          }
        })
      } else {
        appStoreActions.updatePendingWorktreeCreation(current.creationId, {
          chatSessionOptions: { [id]: encoded }
        })
      }
    },
    [agent, creationId]
  )
  const { target, surface, snapshot } = useChatLaunchOptions({
    scopeKey: creationId,
    executionHostId,
    worktreeId,
    agent,
    launchSeed,
    held: pendingCreationChatOptions(entry),
    disabled: entry?.chatInputHandedOff,
    onPick
  })
  const harnessSwitch = usePendingNativeChatHarnessSwitch(entry, target, worktreeId)
  return { surface, snapshot, harnessSwitch }
}
