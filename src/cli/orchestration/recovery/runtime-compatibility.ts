import { basename } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'

// A packaged launcher and a shared tool process publish TOPO_CLI_COMMAND as their executable's path.
function compatibilityCommand(
  raw: string | undefined
): 'topo' | 'topo-ide' | 'topo-dev' | undefined {
  const name = basename((raw ?? '').trim().replaceAll('\\', '/'))
    .replace(/\.(exe|cmd)$/i, '')
    .toLowerCase()
  return name === 'topo' || name === 'topo-ide' || name === 'topo-dev' ? name : undefined
}

export function resolveCompatibilityCliCommand(): 'topo' | 'topo-ide' | 'topo-dev' {
  return (
    compatibilityCommand(process.env.TOPO_CLI_COMMAND) ??
    (process.platform === 'linux' ? 'topo-ide' : 'topo')
  )
}

export function resolvePackagedWindowsCompatibilityCommand(): 'topo' | 'topo-ide' | undefined {
  if (process.env.TOPO_WINDOWS_PACKAGED_CLI_LAUNCHER !== '1') {
    return undefined
  }
  const command = compatibilityCommand(process.env.TOPO_CLI_COMMAND)
  if (command === 'topo' || command === 'topo-ide') {
    return command
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'The packaged Topo launcher did not provide a valid resume command. No question was created.'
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
    process.env.TOPO_DEV_CLI_INVOCATION === '1' ||
    (process.env.TOPO_USER_DATA_PATH?.includes('topo-dev') ?? false)
  )
}

// Linux desktop installs the app CLI as `topo-ide` (GNOME's screen reader owns `orca`), while
// Topo terminals advertise their shim via TOPO_CLI_COMMAND, dev launchers are `topo-dev`, and
// SSH/headless Node CLIs stay `topo`.
export function resolveInvokedCliCommand(): string {
  if (process.platform !== 'linux') {
    return 'topo'
  }
  const configured = process.env.TOPO_CLI_COMMAND?.trim()
  if (configured) {
    return basename(configured)
  }
  if (isDevCliInvocation()) {
    return 'topo-dev'
  }
  return process.env.ELECTRON_RUN_AS_NODE === '1' ? 'topo-ide' : 'topo'
}

// Command lines only: leaves `name:topo`, paths, `topo://`, `topo-ide` and quoted `topo` names intact.
const CLI_COMMAND_WORD = /(^|[\s`(])topo(?=\s|$)/gm
// Skip whole quoted flag values (e.g. `--environment 'run topo dev'`) so no alternative rewrites inside them.
const NEXT_STEP_CLI_COMMAND_SEGMENT =
  /((?:^|[\s(`])--?[a-zA-Z0-9][-\w]*[=\s](?:'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"))|(^|[`$']\s*|\b(?:Run|run)\s+)topo(?=\s|$)/gm

export function withInvokedCliCommand(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'topo'
    ? text
    : text.replace(CLI_COMMAND_WORD, (_match, prefix: string) => `${prefix}${command}`)
}

export function withInvokedCliCommandInNextStep(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'topo'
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
