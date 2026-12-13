import { create } from 'zustand'

export const useUnsentFolderPrompts = create<{
  prompts: string[]
  minimized: boolean
  retain: (prompt: string) => void
  discardFirst: () => void
}>((set) => ({
  prompts: [],
  minimized: false,
  retain: (prompt) => set((state) => ({ prompts: [...state.prompts, prompt] })),
  discardFirst: () => set((state) => ({ prompts: state.prompts.slice(1) }))
}))
