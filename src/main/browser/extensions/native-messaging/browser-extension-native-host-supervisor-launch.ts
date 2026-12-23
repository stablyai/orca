import {
  desktopAppResourcesPathEnv,
  ORCA_APP_RESOURCES_PATH_ENV
} from '../../../../shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys } from '../../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'

const ENTRY_NAME = 'browser-extension-native-host-supervisor-entry'

/** Launch-only variables; the native host gets back whatever Orca itself had. */
const SUPERVISOR_ENV_KEYS = [
  'ELECTRON_RUN_AS_NODE',
  'BUN_OPTIONS',
  'BUN_BE_BUN',
  ORCA_APP_RESOURCES_PATH_ENV
] as const

export type NativeHostSupervisorLaunch = {
  program: string
  args: string[]
  env: NodeJS.ProcessEnv
}

function encodeHostEnvRestore(env: NodeJS.ProcessEnv): string {
  return JSON.stringify(
    Object.fromEntries(
      SUPERVISOR_ENV_KEYS.flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]]))
    )
  )
}

export function restoreNativeHostEnv(
  supervisorEnv: NodeJS.ProcessEnv,
  encoded: string
): NodeJS.ProcessEnv {
  const env = { ...supervisorEnv }
  deleteEnvKeys(env, SUPERVISOR_ENV_KEYS)
  return { ...env, ...JSON.parse(encoded) }
}

export function electronSupervisorLaunch(
  entryPath: string,
  host: { program: string; args: readonly string[] },
  baseEnv: NodeJS.ProcessEnv = process.env
): NativeHostSupervisorLaunch {
  return {
    program: process.execPath,
    args: [entryPath, encodeHostEnvRestore(baseEnv), host.program, ...host.args],
    env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' }
  }
}

export function bunAotSupervisorLaunch(
  runtimePath: string,
  host: { program: string; args: readonly string[] },
  baseEnv: NodeJS.ProcessEnv = process.env
): NativeHostSupervisorLaunch {
  const env = { ...baseEnv }
  deleteEnvKeys(env, SUPERVISOR_ENV_KEYS)
  return {
    program: runtimePath,
    args: buildOrcaInternalChildArgs(ENTRY_NAME, [
      encodeHostEnvRestore(baseEnv),
      host.program,
      ...host.args
    ]),
    env: { ...env, ...desktopAppResourcesPathEnv(undefined, baseEnv), BUN_OPTIONS: '--smol' }
  }
}
