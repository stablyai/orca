import { useCallback } from 'react'
import { useAgreeToLaunchModel } from '@/components/native-chat/session/options/structured/use-confirm-agent-default-model'
import { quickWorkspacePickerInputs } from '@/lib/workspace/creation/quick-workspace-agent-selection'

/** The picker's launch inputs, after asking about a chat model the agent would save as its default;
 *  null when the person declined, which leaves the composer as it was. */
export function useAgreedQuickWorkspacePickerInputs() {
  const agreeToLaunchModel = useAgreeToLaunchModel()
  return useCallback(
    async (
      draft: Parameters<typeof quickWorkspacePickerInputs>[0],
      { entry }: { entry?: Parameters<typeof quickWorkspacePickerInputs>[1] },
      choice: { executionHostId?: Parameters<typeof quickWorkspacePickerInputs>[2] } | undefined
    ) => {
      const picked = quickWorkspacePickerInputs(draft, entry, choice?.executionHostId)
      const { launchInputs } = picked
      const asked =
        draft?.surface === 'chat'
          ? agreeToLaunchModel(
              entry?.catalog,
              launchInputs?.chatSessionOptions ?? launchInputs?.sessionOptions
            )
          : undefined
      if (!asked || !launchInputs) {
        return picked
      }
      const chatSessionOptions = await asked
      return (
        chatSessionOptions && {
          ...picked,
          launchInputs: { ...launchInputs, chatSessionOptions }
        }
      )
    },
    [agreeToLaunchModel]
  )
}
