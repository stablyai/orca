// Stage pinned Node and a content-addressed host script so Windows operations share verified bytes without replacing running clients' code.
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ensureRemoteOrcadNodeRuntime } from '../install/orcad-remote-node-runtime'
import {
  installOrcadWindowsHostScript,
  orcadRemoteBaseDir,
  tagWindowsPreparationError
} from '../install/orcad-remote-windows-node'
import {
  materializeNodeRuntimeArchive,
  nodeRuntimeArchiveCachePath
} from '../../node-runtime/pinned-runtime-materializer'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

export async function prepareWindowsOrcadHost(options: {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  serverTarget: NodeRuntimeTarget
  signal?: AbortSignal
}): Promise<void> {
  const baseDir = orcadRemoteBaseDir(options.host, options.remoteHome)
  const cacheRoot = join(getAppEnvironment().getPath('userData'), 'orcad-artifacts')
  await ensureRemoteOrcadNodeRuntime({
    conn: options.conn,
    host: options.host,
    // The runtime store is a sibling of slots; only this synthetic slot's parent is used.
    slotDir: joinRemotePath(options.host, baseDir, 'orcad-host'),
    target: options.serverTarget,
    offlineArchivePath: nodeRuntimeArchiveCachePath(options.serverTarget, cacheRoot),
    archivePath: () =>
      materializeNodeRuntimeArchive(options.serverTarget, cacheRoot, { signal: options.signal }),
    signal: options.signal
  }).catch((error: unknown) => {
    throw tagWindowsPreparationError(error, 'windows_node_prepare')
  })
  await installOrcadWindowsHostScript(options, baseDir)
}
