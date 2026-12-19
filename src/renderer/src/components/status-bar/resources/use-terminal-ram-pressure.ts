import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { formatMemoryCompact } from './popover/resource-memory-format'
import {
  getTerminalDaemonMemory,
  isOverTerminalRamWarning,
  resolveTerminalRamWarningMb
} from './resource-ram-pressure'

export function useTerminalRamPressure(snapshot: MemorySnapshot | null): {
  terminalMemoryLabel: string | null
  ramOverWarning: boolean
  ramWarningMb: number
} {
  const ramWarningMb = resolveTerminalRamWarningMb(
    useAppStoreKey('settings', (s) => s?.terminalRamWarningMb)
  )
  const bytes = snapshot ? getTerminalDaemonMemory(snapshot) : null
  return {
    terminalMemoryLabel: bytes === null ? null : formatMemoryCompact(bytes),
    ramOverWarning: bytes !== null && isOverTerminalRamWarning(bytes, ramWarningMb),
    ramWarningMb
  }
}
