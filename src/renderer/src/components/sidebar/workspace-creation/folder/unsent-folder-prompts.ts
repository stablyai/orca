import { create } from 'zustand'

export const useUnsentFolderPrompts = create<{
  prompts: string[]
  retain: (prompt: string) => void
  discardFirst: () => void
}>((set) => ({
  prompts: [],
  retain: (prompt) => set((state) => ({ prompts: [...state.prompts, prompt] })),
  discardFirst: () => set((state) => ({ prompts: state.prompts.slice(1) }))
}))

export function discardFirstUnsentFolderPrompt(): void {
  useUnsentFolderPrompts.getState().discardFirst()
}
