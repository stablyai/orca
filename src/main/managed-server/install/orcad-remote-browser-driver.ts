import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { materializedOrcadBrowserDriver } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME,
  ORCAD_BROWSER_DRIVER_DIRNAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  ORCAD_INSTALL_COMPLETE_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { quotePosixShell as q } from '../../../shared/shell/launch/shell-argument-quoting'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import {
  probeFileExistsCommand,
  removeRemoteTreeCommand
} from '../../ssh/remote-exec/ssh-remote-commands'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import { remoteOrcadCoreMatches } from './orcad-remote-legacy-identity'
import { remoteSha256Command } from './remote-sha256-command'
import { uploadRemoteInstallDirectory } from './remote-install-transfers'
import type { OrcadRemoteExecTarget } from './orcad-remote-runtime-control'

type Driver = NonNullable<ReturnType<typeof materializedOrcadBrowserDriver>>
type Transfer = OrcadRemoteExecTarget & { localOrcadDir: string }

/** Before completing a fresh install, check both the transferred driver and its receipt. */
export async function verifyInstalledOrcadBrowserDriver(
  options: Transfer,
  remoteDir: string
): Promise<void> {
  const driver = materializedOrcadBrowserDriver(options.localOrcadDir)
  if (driver) {
    await verifyOrPublish(options, remoteDir, remoteDir, driver)
  }
}

/** A reused slot can gain a driver without touching its server bytes or activation state. */
export async function topUpOrcadBrowserDriver(
  options: Transfer,
  remoteDir: string,
  fullVersion: string
): Promise<void> {
  const driver = materializedOrcadBrowserDriver(options.localOrcadDir)
  if (!driver) {
    return
  }
  const { conn, host, signal } = options
  const installed = joinRemotePath(host, remoteDir, ORCAD_BROWSER_DRIVER_DIRNAME, driver.filename)
  const present = await execHostCommand(conn, host, probeFileExistsCommand(host, installed), {
    signal
  })
  if (
    present.trim() !== 'PARTIAL' ||
    !(await remoteOrcadCoreMatches(options, remoteDir, fullVersion, fullVersion))
  ) {
    return
  }

  const staging = joinRemotePath(host, remoteDir, `.browser-stage-${randomUUID()}`)
  const local = await mkdtemp(join(tmpdir(), 'orcad-browser-driver-'))
  try {
    const source = join(options.localOrcadDir, ORCAD_BROWSER_DRIVER_DIRNAME)
    const payload = join(local, ORCAD_BROWSER_DRIVER_DIRNAME)
    await mkdir(payload)
    for (const name of [driver.filename, ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME]) {
      await copyFile(join(source, name), join(payload, name))
    }
    await uploadRemoteInstallDirectory(conn, local, staging, host, { signal })
    await verifyOrPublish(options, remoteDir, staging, driver, fullVersion)
  } finally {
    await execHostCommand(conn, host, removeRemoteTreeCommand(host, staging)).catch(() => {})
    await rm(local, { recursive: true, force: true })
  }
}

async function verifyOrPublish(
  { conn, host, signal }: OrcadRemoteExecTarget,
  slot: string,
  source: string,
  { filename, sha256 }: Driver,
  fullVersion?: string
): Promise<void> {
  const driverDir = joinRemotePath(host, source, ORCAD_BROWSER_DRIVER_DIRNAME)
  const browser = joinRemotePath(host, driverDir, filename)
  const receipt = joinRemotePath(host, driverDir, ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME)
  const dest = joinRemotePath(host, slot, ORCAD_BROWSER_DRIVER_DIRNAME)
  const marker = joinRemotePath(host, slot, ORCAD_VERSION_FILENAME)
  const sentinel = joinRemotePath(host, slot, ORCAD_INSTALL_COMPLETE_FILENAME)
  const verify = [
    `[ -d ${q(driverDir)} ] && [ ! -L ${q(driverDir)} ]`,
    `[ -f ${q(browser)} ] && [ ! -L ${q(browser)} ]`,
    `[ -f ${q(receipt)} ] && [ ! -L ${q(receipt)} ]`,
    `[ "$(cat ${q(receipt)})" = ${q(sha256)} ]`,
    `[ "$(${remoteSha256Command(q(browser))})" = ${q(sha256)} ]`
  ].join(' && ')
  const publish = fullVersion
    ? [
        `[ -d ${q(slot)} ] && [ ! -L ${q(slot)} ] && [ -f ${q(sentinel)} ]`,
        `[ "$(cat ${q(marker)})" = ${q(fullVersion)} ]`,
        `chmod 755 ${q(browser)}`,
        // A directory rename publishes the receipt and executable together. A peer may win.
        `{ [ -e ${q(dest)} ] || mv -n ${q(driverDir)} ${q(`${slot}/`)}; }`
      ].join(' && ')
    : `chmod 755 ${q(browser)}`
  const command = isWindowsRemoteHost(host)
    ? orcadWindowsSlotOpCommand(host, slot, 'browser-driver', [
        browser,
        receipt,
        sha256,
        ...(fullVersion ? [driverDir, dest, marker, sentinel, fullVersion] : [])
      ])
    : `${verify} && ${publish} && echo VERIFIED`
  const output = await execHostCommand(conn, host, command, { signal })
  if (output.trim() !== 'VERIFIED') {
    throw new Error('The installed Orca browser driver could not be verified')
  }
}
