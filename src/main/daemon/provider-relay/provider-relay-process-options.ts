import {
  claudeChildClosePolicy,
  claudeChildCloseProven
} from '../../claude/child-process/claude-child-exit-proof-ladder'
import type { ProviderSpawnStorageAdmissionOptions } from '../../storage-admission'
import type { ProviderRelaySpawnSpec } from '../protocol/daemon-provider-relay-protocol'
import type { ProviderRelayDirectory } from './provider-relay-directory'

type RelaySpawnArgs = Parameters<ProviderRelayDirectory['spawn']>

/** Windows accepts a voluntary stdin-end exit without reaping its process tree. */
export function providerRelayProcessOptions(platform: NodeJS.Platform) {
  if (platform === 'win32') {
    return {
      policy: (supervised: boolean) => claudeChildClosePolicy(supervised, platform),
      acceptClose: claudeChildCloseProven
    }
  }
  return {
    acceptClose: (result: { root: string; tree: string | null }) =>
      result.root === 'exited' && result.tree === 'exited'
  }
}

export function buildProviderRelaySpawnArgs(
  spec: ProviderRelaySpawnSpec,
  platform: NodeJS.Platform,
  spawnImpl?: RelaySpawnArgs[1]['spawnImpl'],
  storageAdmission?: ProviderSpawnStorageAdmissionOptions,
  useOwnerScope = true
): RelaySpawnArgs {
  return [
    {
      command: spec.command,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
      ...(spec.explicitEnvKeys !== undefined ? { explicitEnvKeys: [...spec.explicitEnvKeys] } : {})
    },
    {
      site: 'daemon-provider-relay',
      allowHost: false,
      platform,
      inheritedEnv: {},
      ownerExecutable: spec.ownerExecutable,
      useOwnerScope,
      ...providerRelayProcessOptions(platform),
      ...(spawnImpl ? { spawnImpl } : {}),
      ...(storageAdmission ? { storageAdmission } : {})
    }
  ]
}
