import type { AppState } from '../types'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

/** A WSL host for distro Ubuntu whose move journal names `repo-p1`: the replaced-distro ghost setup. */
export function replacedDistroGhostState(
  environmentId = 'wsl:ubuntu'
): Pick<AppState, 'runtimeEnvironments' | 'wslMovedProjects'> {
  return {
    runtimeEnvironments: [
      publicRuntimeEnvironment({
        id: environmentId,
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      })
    ],
    wslMovedProjects: [
      {
        kind: 'repo',
        id: 'repo-p1',
        displayName: 'p1',
        path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\p1-local',
        distro: 'Ubuntu'
      }
    ]
  }
}
