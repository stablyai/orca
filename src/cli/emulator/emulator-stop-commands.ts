import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { getCloseTabParam } from './emulator-tabs'

type EmulatorKillResult = {
  deviceUdid?: string
}

type EmulatorShutdownResult = EmulatorKillResult

export const EMULATOR_STOP_HANDLERS: Record<string, CommandHandler> = {
  'emulator kill': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.kill', {
      ...(await getCloseTabParam(flags, client)),
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorKillResult
      return `Killed ${result.deviceUdid || target.device || 'emulator'}`
    })
  },
  'emulator shutdown': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.shutdown', {
      ...(await getCloseTabParam(flags, client)),
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorShutdownResult
      return `Shut down ${result.deviceUdid || target.device || 'emulator'}`
    })
  }
}
