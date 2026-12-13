import { randomUUID } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { writePiExtensionFile } from '../launch/pi-extension-file'
import { inspectProcessLiveness } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import {
  PI_BACKGROUND_WORK_BRIDGE_FILE,
  getPiBackgroundWorkBridgeSource
} from './rpc-background-work-bridge-source'

export type PiBackgroundWorkLaunch = {
  extension: string
  /** This child's private request folder, named for the Orca process that owns it; the child creates it. */
  directory: string
}

export function piBackgroundWorkProbesDir(): string | null {
  try {
    return join(getAppEnvironment().getPath('userData'), 'pi-native-chat', 'probes')
  } catch {
    return null
  }
}

/** Write the bridge once per content change; null leaves the chat without idle protection, never unlaunched. */
export async function ensurePiBackgroundWorkBridge(
  onFailed: (error: unknown) => void,
  directory?: string
): Promise<PiBackgroundWorkLaunch | null> {
  const source = getPiBackgroundWorkBridgeSource()
  try {
    directory ??= join(getAppEnvironment().getPath('userData'), 'pi-native-chat')
    const path = await writePiExtensionFile(directory, PI_BACKGROUND_WORK_BRIDGE_FILE, source)
    const probes = join(directory, 'probes')
    await reclaimAbandonedProbeFolders(probes)
    return { extension: path, directory: join(probes, `${process.pid}-${randomUUID()}`) }
  } catch (error) {
    onFailed(error)
    return null
  }
}

const activeProbeFolders = new Set<string>()

/** Track or release a kept Pi child's probe folder while this app owns or reattaches its relay. */
export function trackPiProbeFolder(pathOrName: string | null | undefined, active: boolean): void {
  const name = pathOrName ? basename(pathOrName) : ''
  if (name) {
    if (active) {
      activeProbeFolders.add(name)
    } else {
      activeProbeFolders.delete(name)
    }
  }
}

/** A folder outlives its child only when its owner died; active or kept Pi relay folders stay. */
export async function reclaimAbandonedProbeFolders(probes: string): Promise<void> {
  const names = await readdir(probes).catch(() => [])
  await Promise.all(
    names.map(async (name) => {
      if (activeProbeFolders.has(name)) {
        return
      }
      const owner = Number(name.split('-')[0])
      if (
        !Number.isInteger(owner) ||
        owner === process.pid ||
        inspectProcessLiveness(owner).status !== 'exited'
      ) {
        return
      }
      await rm(join(probes, name), { recursive: true, force: true }).catch(() => {})
    })
  )
}
