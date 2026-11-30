import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { orcadAgentBrowserNativeName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import {
  probeFileExistsCommand,
  removeRemoteTreeCommand,
  restoreRemoteTreeCommand
} from '../../ssh/remote-exec/ssh-remote-commands'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import { uploadRemoteInstallDirectory } from './remote-install-transfers'

/** The optional browser drivers this bundle carries for the host (one per libc on Linux). */
async function localBrowserDrivers(host: RemoteHostPlatform, localDir: string): Promise<string[]> {
  const libcs = host.os === 'linux' ? (['glibc', 'musl'] as const) : (['glibc'] as const)
  const names = libcs.map((libc) => orcadAgentBrowserNativeName(host.os, host.arch, libc))
  const present = await Promise.all(
    names.map((name) =>
      stat(join(localDir, name)).then(
        (info) => info.isFile(),
        () => false
      )
    )
  )
  return names.filter((_, index) => present[index])
}

/**
 * A reused slot gets the optional browser driver this bundle carries and it lacks: the server's
 * identity leaves the driver out (#45450), so a slot installed by a bundle without one is reused
 * as it is. The driver is staged beside the slot's files and moved in only where none exists, so
 * a running server's files are never overwritten; the server picks it up without a restart. Best
 * effort: a failure leaves the slot as it was and the browser reports its driver missing. True once
 * the slot has every driver this bundle carries.
 */
export async function topUpOrcadBrowserDriver(
  options: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    localOrcadDir: string
    signal?: AbortSignal
  },
  remoteDir: string
): Promise<boolean> {
  const { conn, host, signal } = options
  let complete = true
  for (const name of await localBrowserDrivers(host, options.localOrcadDir)) {
    const installed = joinRemotePath(host, remoteDir, name)
    const probe = await execHostCommand(conn, host, probeFileExistsCommand(host, installed), {
      signal
    }).catch(() => null)
    if (probe?.trim() === 'COMPLETE') {
      continue
    }
    if (probe?.trim() !== 'PARTIAL') {
      complete = false
      continue
    }
    const staging = joinRemotePath(host, remoteDir, `.browser-driver-${randomUUID()}`)
    let local: string | null = null
    try {
      local = await mkdtemp(join(tmpdir(), 'orcad-browser-driver-'))
      await copyFile(join(options.localOrcadDir, name), join(local, name))
      await uploadRemoteInstallDirectory(conn, local, staging, host, { signal })
      const staged = joinRemotePath(host, staging, name)
      if (!isWindowsRemoteHost(host)) {
        await execHostCommand(conn, host, `chmod 755 ${quotePosixShell(staged)}`, { signal })
      }
      const moved = await execHostCommand(
        conn,
        host,
        restoreRemoteTreeCommand(host, staged, installed),
        { signal }
      )
      // BUSY: another desktop moved the same driver in first.
      complete &&= /MOVED|BUSY/.test(moved)
    } catch (error) {
      complete = false
      console.warn(
        '[orcad-install] Could not add the browser driver to the installed server:',
        error
      )
    } finally {
      // Unsignalled: an aborted top-up still clears its staging.
      await execHostCommand(conn, host, removeRemoteTreeCommand(host, staging)).catch(() => {})
      if (local) {
        await rm(local, { recursive: true, force: true }).catch(() => {})
      }
    }
  }
  return complete
}
