import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { getCloseTabParam } from './emulator-tabs'

type EmulatorKillResult = {
  deviceUdid?: string
  stillInUse?: boolean
}

type EmulatorShutdownResult = EmulatorKillResult

export const EMULATOR_STOP_HANDLERS: Record<string, CommandHandler> = {
  'emulator kill': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.kill', {
      ...(await getCloseTabParam(flags, client)),
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree,
      force: flags.get('force') === true
    })
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorKillResult
      const device = result.deviceUdid || target.device || 'emulator'
      return result.stillInUse
        ? `Detached this workspace from ${device}; it keeps running for the others attached to it.`
        : `Killed ${device}`
    })
  },
  'emulator shutdown': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.shutdown', {
      ...(await getCloseTabParam(flags, client)),
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree,
      force: flags.get('force') === true
    })
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorShutdownResult
      return `Shut down ${result.deviceUdid || target.device || 'emulator'}`
    })
  }
}
