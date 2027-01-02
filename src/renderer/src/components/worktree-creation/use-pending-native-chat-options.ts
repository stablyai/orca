import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useNewChatOptionSnapshot } from '@/components/native-chat/session/options/structured/use-new-chat-option-snapshot'
import { encodeStructuredAgentSessionOptionValue } from '#shared/agent-session/options/selection/structured-agent-session-option-codec'
import {
  AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID,
  agentDefaultModelPick
} from '#shared/agent-session/options/selection/agent-default-model-consent'
import { useConfirmAgentDefaultModel } from '@/lib/agent-session/options/use-confirm-agent-default-model'
import { appStoreActions } from '@/store/actions'
import {
  pendingCreationChatAgent,
  pendingCreationChatOptions,
  samePendingChatLaunch,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { rememberChosenModel } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import { usePendingNativeChatHarnessSwitch } from './use-pending-native-chat-harness-switch'
import type { SessionOptionsSurface } from '#shared/native-chat/input/native-chat-session-options'

export function usePendingNativeChatOptions(
  entry: PendingWorktreeCreation | undefined,
  executionHostId: string | undefined,
  worktreeId: string | undefined
) {
  const agent = pendingCreationChatAgent(entry)
  const creationId = entry?.creationId
  const creating = entry?.status === 'creating'
  const confirmAgentDefault = useConfirmAgentDefaultModel()
  const { target, optionView, snapshot, demandModelCatalog, chosenModel } =
    useNewChatOptionSnapshot({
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
        const readCurrent = () =>
          creationId ? useAppStore.getState().pendingWorktreeCreations[creationId] : undefined
        const before = readCurrent()
        const encoded = encodeStructuredAgentSessionOptionValue(id, value)
        if (
          !before ||
          before.status !== 'creating' ||
          before.chatInputHandedOff ||
          pendingCreationChatAgent(before) !== agent ||
          encoded === null ||
          !snapshot.some((option) => option.id === id && option.settable)
        ) {
          return { snapshot }
        }
        const agentDefault = optionView ? agentDefaultModelPick(optionView, id, value) : undefined
        if (agentDefault) {
          const label = optionView?.catalog?.models.find((row) => row.id === agentDefault)?.label
          if (!(await confirmAgentDefault?.(label ?? agentDefault))) {
            return { snapshot }
          }
        }
        const current = readCurrent()
        if (
          current?.status === 'creating' &&
          !current.chatInputHandedOff &&
          pendingCreationChatAgent(current) === agent &&
          (!agentDefault || samePendingChatLaunch(before, current))
        ) {
          const picked = agentDefault
            ? { [id]: encoded, [AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]: agentDefault }
            : { [id]: encoded }
          if (current.chatLaunchPick) {
            appStoreActions.updatePendingWorktreeCreation(current.creationId, {
              chatLaunchPick: {
                agent: current.chatLaunchPick.agent,
                options: { ...current.chatLaunchPick.options, ...picked }
              }
            })
          } else {
            appStoreActions.updatePendingWorktreeCreation(current.creationId, {
              chatSessionOptions: picked
            })
          }
          if (agent && target && (id === 'model' || id === 'effort')) {
            rememberChosenModel(
              target,
              agent,
              { ...(chosenModel ? { model: chosenModel } : {}), [id]: encoded },
              current.creationId
            )
          }
        }
        return { snapshot }
      },
      invokeAction: async () => ({ snapshot }),
      subscribe: () => () => {}
    }),
    [
      agent,
      chosenModel,
      confirmAgentDefault,
      creating,
      creationId,
      demandModelCatalog,
      optionView,
      snapshot,
      target
    ]
  )
  const harnessSwitch = usePendingNativeChatHarnessSwitch(entry, target, worktreeId)
  return { surface, snapshot, harnessSwitch }
}
