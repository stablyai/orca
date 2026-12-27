import { readFile } from 'node:fs/promises'
import { workerLaunchEnvRefusal } from '#shared/agent-launch/startup/worker-launch-env'
import { ORCHESTRATION_WORKER_LAUNCH_ENV_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRequestSelection } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { resolveCallerFilePath } from '../../arguments/caller-file-path'
import { getPresentNonBlankRepeatedStringFlag, getPresentStringFlag } from '../../arguments/flags'
import { decodeInputText } from '../../arguments/flag-or-stdin-payload'
import { RuntimeClientError } from '../../runtime/connection/types'

/** `--env-from` lines, then `--env` over them. Refusals name the variable or line, never a value. */
export async function readWorkerStartEnv(
  flags: Map<string, string | boolean>,
  cwd: string,
  callerEnv: NodeJS.ProcessEnv = process.env
): Promise<Record<string, string> | undefined> {
  const env: Record<string, string> = {}
  // Not --env-file: Node takes that flag for itself, even after the script name.
  const path = getPresentStringFlag(flags, 'env-from')
  if (path !== undefined) {
    const resolved = resolveCallerFilePath(path, cwd)
    const bytes = await readFile(resolved).catch((error: unknown) => {
      const reason = error instanceof Error && 'code' in error ? String(error.code) : 'unreadable'
      return refuse(`Could not read ${resolved}: ${reason}`)
    })
    const file = parseWorkerEnvFile(decodeInputText(bytes, resolved), resolved)
    if (Object.keys(file).length === 0) {
      refuse(`${resolved} sets no variables`)
    }
    Object.assign(env, file)
  }
  for (const entry of getPresentNonBlankRepeatedStringFlag(flags, 'env')) {
    const eq = entry.indexOf('=')
    const name = eq === -1 ? entry : entry.slice(0, eq)
    const copied = Object.hasOwn(callerEnv, name) ? callerEnv[name] : undefined
    const value = eq === -1 ? copied : entry.slice(eq + 1)
    if (value === undefined) {
      refuse(`--env ${name} copies ${name} from this shell, where it is not set.`)
    }
    setChecked(env, name, value, '--env')
  }
  return Object.keys(env).length > 0 ? env : undefined
}

export function parseWorkerEnvFile(text: string, label: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [index, raw] of text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const where = `${label} line ${index + 1}`
    const assignment = line.replace(/^export[ \t]+/, '')
    const eq = assignment.indexOf('=')
    if (eq === -1) {
      refuse(`${where} is not NAME=value`)
    }
    const value = assignment.slice(eq + 1).trim()
    const quote = value[0]
    if (quote === '"' || quote === "'") {
      // A half-quoted value is a multi-line or commented one, which would start with the wrong secret.
      if (value.length < 2 || value.indexOf(quote, 1) !== value.length - 1) {
        refuse(`${where} has a quoted value that does not end at the end of the line`)
      }
      setChecked(env, assignment.slice(0, eq).trim(), value.slice(1, -1), where)
    } else {
      setChecked(env, assignment.slice(0, eq).trim(), value, where)
    }
  }
  return env
}

function setChecked(env: Record<string, string>, name: string, value: string, where: string): void {
  const refusal = workerLaunchEnvRefusal(name, value)
  if (refusal) {
    refuse(`${where}: ${name || 'an empty name'} ${refusal}`)
  }
  // Windows keeps the last of two names differing only in case, so a repeated name moves to the end.
  delete env[name]
  env[name] = value
}

function refuse(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

/** Checks the runtime on the connection that carries the start: an older one drops env unread. */
export function workerEnvRecipientCheck(params: unknown): RuntimeRequestSelection {
  return {
    paramsForStatus: (status) => {
      const capabilities =
        typeof status === 'object' && status !== null && 'capabilities' in status
          ? status.capabilities
          : undefined
      if (
        Array.isArray(capabilities) &&
        capabilities.includes(ORCHESTRATION_WORKER_LAUNCH_ENV_RUNTIME_CAPABILITY)
      ) {
        return params
      }
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The connected Orca runtime does not support worker-start --env. Update or restart Orca and try again.',
        { requestSent: false, effectsApplied: false }
      )
    }
  }
}
