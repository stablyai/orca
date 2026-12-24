import { runProcess } from '@orca/process-host'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { EmulatorError } from './emulator-errors'
import { mapSimctlError } from './simctl-simulator-devices'

export async function runSimctl(args: readonly string[], timeoutMs = 30_000): Promise<string> {
  const result = await runProcess({
    program: 'xcrun',
    args: ['simctl', ...args],
    timeoutMs
  }).catch((error: Error) => {
    throw mapSimctlError(error)
  })
  // Checked first: whatever simctl printed before it hung is not why it failed.
  if (result.timedOut) {
    throw new EmulatorError(
      'emulator_error',
      emulatorFailureText('simulatorNotResponding', { command: args[0] })
    )
  }
  if (result.code !== 0) {
    throw mapSimctlError(new Error(result.stderr.trim() || `simctl ${args[0]} failed.`))
  }
  return result.stdout
}
