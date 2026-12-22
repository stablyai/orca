import { basename } from 'node:path'
import { getPackagedAppRoot } from '../../runtime/app-launch/packaged-cli-interpreter'
import { RuntimeClientError } from '../../runtime/connection/types'
import { quiboCliCommand } from '../../../shared/quibo/branding'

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

export function isDevCliInvocation(): boolean {
  return (
    process.env.ORCA_DEV_CLI_INVOCATION === '1' ||
    (process.env.ORCA_USER_DATA_PATH?.includes('orca-dev') ?? false)
  )
}

// Linux desktop installs the app CLI as `orca-ide` (GNOME's screen reader owns `orca`), while
// Orca terminals advertise their shim via ORCA_CLI_COMMAND, dev launchers are `orca-dev`, and
// SSH/headless Node CLIs stay `orca`.
export function resolveInvokedCliCommand(): string {
  if (process.platform !== 'linux') {
    return quiboCliCommand(process.platform, getPackagedAppRoot() ?? process.argv[1]) ?? 'orca'
  }
  const configured = process.env.ORCA_CLI_COMMAND?.trim()
  if (configured) {
    return basename(configured)
  }
  if (isDevCliInvocation()) {
    return 'orca-dev'
  }
  return process.env.ELECTRON_RUN_AS_NODE === '1' ? 'orca-ide' : 'orca'
}

// Command lines only: leaves `name:orca`, paths, `orca://`, `orca-ide` and quoted `orca` names intact.
const CLI_COMMAND_WORD = /(^|[\s`(])orca(?=\s|$)/gm
// Skip whole quoted flag values (e.g. `--environment 'run orca dev'`) so no alternative rewrites inside them.
const NEXT_STEP_CLI_COMMAND_SEGMENT =
  /((?:^|[\s(`])--?[a-zA-Z0-9][-\w]*[=\s](?:'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"))|(^|[`$']\s*|\b(?:Run|run)\s+)orca(?=\s|$)/gm

export function withInvokedCliCommand(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'orca'
    ? text
    : text.replace(CLI_COMMAND_WORD, (_match, prefix: string) => `${prefix}${command}`)
}

export function withInvokedCliCommandInNextStep(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'orca'
    ? text
    : text.replace(
        NEXT_STEP_CLI_COMMAND_SEGMENT,
        (match, flagValue: string | undefined, prefix: string | undefined) =>
          flagValue !== undefined ? match : `${prefix ?? ''}${command}`
      )
}

export function withInvokedCliCommandInErrorData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || !('nextSteps' in data)) {
    return data
  }
  const rawSteps = (data as { nextSteps?: unknown }).nextSteps
  if (!Array.isArray(rawSteps)) {
    return data
  }
  return {
    ...data,
    nextSteps: rawSteps.map((step) =>
      typeof step === 'string' ? withInvokedCliCommandInNextStep(step) : step
    )
  }
}
