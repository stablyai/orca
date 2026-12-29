import { defineMethod } from '../../core'
import { isWindowsPwshInstalledAsync } from '../../../../providers/shell-launch/windows/powershell-launch-async'
import { isWslAvailableAsync } from '../../../../wsl/discovery/wsl-availability'
import { listWslDistrosAsync } from '../../../../wsl/discovery/distro-catalog'
import { refreshGitBashAvailabilityAsync } from '../../../../pty/shell-startup/git-bash'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { pauseNewWork, readNewWorkPause, resumeNewWork } from '../../../hosts/new-work-pause'

const NEW_WORK_ACCESS = {
  permission: 'host-admin',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null
} as const

export const HOST_CAPABILITY_METHODS = [
  defineMethod({
    name: 'host.newWork.pause',
    ...NEW_WORK_ACCESS,
    handler: async (_params, { runtime }) => pauseNewWork(runtime)
  }),
  defineMethod({
    name: 'host.newWork.status',
    ...NEW_WORK_ACCESS,
    handler: async (_params, { runtime }) => readNewWorkPause(runtime)
  }),
  defineMethod({
    name: 'host.newWork.resume',
    ...NEW_WORK_ACCESS,
    handler: async (_params, { runtime }) => resumeNewWork(runtime)
  }),
  defineMethod({
    name: 'host.platform',
    permission: 'workspace',
    share: 'not-shared',
    // Shell and agent availability are facts about the machine that spawns the process.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: async () => ({ platform: process.platform })
  }),
  // Capability reads must not block this host's main loop with synchronous wsl.exe/pwsh.exe probes (up to 5s).
  defineMethod({
    name: 'host.wsl.isAvailable',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['host.wsl.isAvailable']> => isWslAvailableAsync()
  }),
  defineMethod({
    name: 'host.wsl.listDistros',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['host.wsl.listDistros']> => listWslDistrosAsync()
  }),
  defineMethod({
    name: 'host.pwsh.isAvailable',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['host.pwsh.isAvailable']> =>
      isWindowsPwshInstalledAsync()
  }),
  defineMethod({
    name: 'host.gitBash.isAvailable',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['host.gitBash.isAvailable']> =>
      refreshGitBashAvailabilityAsync()
  })
]
