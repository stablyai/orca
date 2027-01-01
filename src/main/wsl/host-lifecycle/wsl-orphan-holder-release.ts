/** Which recorded `wsl.exe` holders an Orca launch keeps, and releasing the rest. */
import { existsSync } from 'node:fs'
import { readWslHostDeployments } from '#shared/remote-runtime/host-store/runtime-environment-registry'
import { sameWslDistro } from './add-and-remove/wsl-host-add-admission'
import { createWslDistroHolder } from '../discovery/wsl-distro-holder'
import type { WslDistroHolder, WslDistroHolderAdoption } from '../discovery/wsl-distro-holder-types'
import {
  listWslDistroHolderRecordDistros,
  wslDistroHolderDirectory
} from '../discovery/wsl-distro-holder-record'

/**
 * Which holders to keep: none when hosts are off (`keepHostHolders` false); else a host's, re-read per holder so an Add
 * that lands meanwhile keeps its own. Unreadable host records keep every holder (unverifiable),
 * and a host whose Remove is pending already released its holder, so nothing re-adopts it.
 */
export function wslHolderKeepPolicy(args: {
  userDataPath: string
  keepHostHolders: boolean
  isAdding?: (distro: string) => boolean
}): (distro: string) => Promise<boolean> {
  return async (distro) => {
    if (!args.keepHostHolders) {
      return false
    }
    if (args.isAdding?.(distro)) {
      return true
    }
    try {
      const { deployments, unreadableEnvironmentIds } = await readWslHostDeployments(
        args.userDataPath
      )
      return (
        args.isAdding?.(distro) === true ||
        unreadableEnvironmentIds.size > 0 ||
        deployments.some((record) => sameWslDistro(record.distro, distro) && !record.pendingStop)
      )
    } catch (error) {
      console.warn('[wsl-hosts] Could not read WSL host records; keeping the holder:', error)
      return true
    }
  }
}

/**
 * Releases the recorded holders `isWanted` refuses. With no holder ever recorded (every user who
 * never ran a WSL host) it only checks that one folder exists: no process table, no `wsl.exe`.
 */
export async function releaseUnwantedWslHolders(args: {
  userDataPath: string
  isWanted: (distro: string) => boolean | Promise<boolean>
  holder?: () => WslDistroHolder
}): Promise<WslDistroHolderAdoption[]> {
  if (!existsSync(wslDistroHolderDirectory(args.userDataPath))) {
    return []
  }
  const distros = await listWslDistroHolderRecordDistros(args.userDataPath)
  let holder: WslDistroHolder | undefined
  const outcomes = await Promise.all(
    distros.map(async (distro) => {
      if (await args.isWanted(distro)) {
        return undefined
      }
      holder ??= args.holder?.() ?? createWslDistroHolder({ userDataPath: args.userDataPath })
      return { distro, state: await holder.release(distro) }
    })
  )
  return outcomes.filter((outcome): outcome is WslDistroHolderAdoption => outcome !== undefined)
}
