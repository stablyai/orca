import type {
  HostTerminalOccupancy,
  TerminalLimitStatus
} from '../../shared/terminal/runtime-policy/terminal-limit-policy'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

type TerminalCapacityStatus = TerminalLimitStatus & { usage: HostTerminalOccupancy }

function requireTerminalCapacity(status: TerminalLimitStatus | null): TerminalCapacityStatus {
  if (status === null) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This host’s terminal service does not support reporting running-terminal capacity.'
    )
  }
  if (!status.usage) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This host reports its terminal limit but not current slot usage. Update the terminal service to view the capacity breakdown.'
    )
  }
  return { ...status, usage: status.usage }
}

function formatTerminalCapacity(status: TerminalCapacityStatus): string {
  const usage = status.usage
  return [
    usage.terminalsInUse === null
      ? `Running-terminal slots: total unavailable; limit ${status.maxTerminals}`
      : `Running-terminal slots: ${usage.terminalsInUse} of ${status.maxTerminals} in use`,
    `Current service: ${usage.currentServiceLive} live, ${usage.currentServiceReserved} reserved for starts`,
    usage.otherServicesInUse === null
      ? 'Other Orca terminal services: unavailable (ledger could not be read completely)'
      : `Other Orca terminal services: ${usage.otherServicesInUse} live or starting`,
    `Limit source: ${status.source}`,
    ...(status.savedUnreadable
      ? [`Couldn’t read the saved terminal limit; using ${status.maxTerminals}.`]
      : []),
    `System PTY limit: ${status.systemPtyLimit ?? 'unavailable'} (system capacity, not available slots)`,
    'Counts follow terminal admission; terminal list rows and listening ports are separate.'
  ].join('\n')
}

export const TERMINAL_CAPACITY_HANDLERS: Record<string, CommandHandler> = {
  'terminal capacity': async ({ client, json }) => {
    const response = await client.call<TerminalLimitStatus | null>('terminalDaemon.limit')
    printResult(
      { ...response, result: requireTerminalCapacity(response.result) },
      json,
      formatTerminalCapacity
    )
  }
}
