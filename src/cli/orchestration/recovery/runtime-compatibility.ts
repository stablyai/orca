import { basename } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  CLI_COMMAND_NAME,
  CLI_DEV_COMMAND_NAME,
  isDevProfileUserDataPath
} from '../../../shared/app-lifecycle/identity/product-identity'

export function resolveCompatibilityCliCommand():
  | typeof CLI_COMMAND_NAME
  | typeof CLI_DEV_COMMAND_NAME {
  const configured = process.env.KAIRO_CLI_COMMAND
  if (configured === CLI_COMMAND_NAME || configured === CLI_DEV_COMMAND_NAME) {
    return configured
  }
  return CLI_COMMAND_NAME
}

export function resolvePackagedWindowsCompatibilityCommand():
  | typeof CLI_COMMAND_NAME
  | typeof CLI_DEV_COMMAND_NAME
  | undefined {
  if (process.env.ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER !== '1') {
    return undefined
  }
  const command = process.env.KAIRO_CLI_COMMAND
  if (command === CLI_COMMAND_NAME || command === CLI_DEV_COMMAND_NAME) {
    return command
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'The packaged Orca launcher did not provide a valid resume command. No question was created.'
  )
}

export async function flushOrchestrationStdout(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write('', (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

export function isDevCliInvocation(): boolean {
  return (
    process.env.ORCA_DEV_CLI_INVOCATION === '1' ||
    isDevProfileUserDataPath(process.env.ORCA_USER_DATA_PATH)
  )
}

// Kairo terminals advertise their launcher via KAIRO_CLI_COMMAND; dev launchers are `kairo-dev`,
// and packaged/hosted CLIs are `kairo`.
export function resolveInvokedCliCommand(): string {
  const configured = process.env.KAIRO_CLI_COMMAND?.trim()
  if (configured) {
    return basename(configured)
  }
  return isDevCliInvocation() ? CLI_DEV_COMMAND_NAME : CLI_COMMAND_NAME
}
