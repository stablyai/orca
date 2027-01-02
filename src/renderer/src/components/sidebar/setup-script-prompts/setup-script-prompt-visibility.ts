import { create } from 'zustand'

const useSetupScriptPromptVisibility = create<{ visible: boolean }>(() => ({ visible: false }))

export function setSetupScriptPromptVisible(visible: boolean): void {
  useSetupScriptPromptVisibility.setState({ visible })
}

export function useSetupScriptPromptShowing(): boolean {
  return useSetupScriptPromptVisibility((state) => state.visible)
}
