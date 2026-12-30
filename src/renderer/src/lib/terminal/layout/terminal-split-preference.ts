import { useAppStore } from '@/store/index'

export function shouldEqualizeTerminalSplits(): boolean {
  return useAppStore.getState().settings?.terminalEqualizeSplits !== false
}
