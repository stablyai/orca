import { spawnProcess } from '@orca/process-host'
import { forkProcess } from '@orca/process-host/fork-process'
import type { ChildProcess } from 'node:child_process'
import { dirname } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import { desktopAppResourcesPathEnv } from '../../../shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys, nodeModeEnv } from '../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../shared/runtime/orcad-internal-child'
import { COMPUTER_SIDECAR_DEV_BUILD_ENV } from './computer-sidecar-dev-build-env'
import { packagedProviderPathEnv } from './computer-sidecar-provider-path-env'
import { macOSHelperAppPathEnv } from './computer-sidecar-runtime-exec'

export function startComputerSidecarChild(
  entryPath: string,
  internalRuntimeExec: string | null
): ChildProcess {
  const baseEnv = {
    ...process.env,
    ORCA_COMPUTER_SIDECAR: '1',
    [COMPUTER_SIDECAR_DEV_BUILD_ENV]:
      hasAppEnvironment() && !getAppEnvironment().isPackaged() ? '1' : '0'
  }
  return internalRuntimeExec
    ? spawnProcess({
        program: internalRuntimeExec,
        args: buildOrcaInternalChildArgs('computer-sidecar'),
        cwd: dirname(internalRuntimeExec),
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: (() => {
          // Bun has no process.resourcesPath, so the compiled sidecar cannot find the packaged desktop scripts itself.
          // baseEnv is spread last so an override the user already set wins.
          const env: NodeJS.ProcessEnv = {
            ...(typeof process.resourcesPath === 'string'
              ? packagedProviderPathEnv(process.resourcesPath, process.platform)
              : {}),
            ...baseEnv,
            ...macOSHelperAppPathEnv(),
            ...desktopAppResourcesPathEnv()
          }
          deleteEnvKeys(env, ['BUN_OPTIONS', 'BUN_BE_BUN'])
          env.BUN_OPTIONS = '--smol'
          return env
        })()
      })
    : forkProcess({
        modulePath: entryPath,
        args: [],
        cwd: dirname(process.execPath),
        execArgv: isBunStandaloneRuntime() ? [] : ['--max-semi-space-size=4'],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: nodeModeEnv(baseEnv)
      })
}
