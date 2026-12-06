import { basename } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'

// A packaged launcher and a shared tool process publish ORCA_CLI_COMMAND as their executable's path.
function compatibilityCommand(
  raw: string | undefined
): 'orca' | 'orca-ide' | 'orca-dev' | undefined {
  const name = basename((raw ?? '').trim().replaceAll('\\', '/'))
    .replace(/\.(exe|cmd)$/i, '')
    .toLowerCase()
  return name === 'orca' || name === 'orca-ide' || name === 'orca-dev' ? name : undefined
}

export function resolveCompatibilityCliCommand(): 'orca' | 'orca-ide' | 'orca-dev' {
  return (
    compatibilityCommand(process.env.ORCA_CLI_COMMAND) ??
    (process.platform === 'linux' ? 'orca-ide' : 'orca')
  )
}

export function resolvePackagedWindowsCompatibilityCommand(): 'orca' | 'orca-ide' | undefined {
  if (process.env.ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER !== '1') {
    return undefined
  }
  const command = compatibilityCommand(process.env.ORCA_CLI_COMMAND)
  if (command === 'orca' || command === 'orca-ide') {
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
