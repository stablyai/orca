import { randomUUID } from 'node:crypto'
import { access, copyFile, link, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { listOrcadArtifactFilenames } from '../../orcad/artifact-slots/orcad-artifact-identity'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { cachedBrowserMatches } from '../../orcad/artifact-slots/orcad-artifact-source-verification'
import { materializedOrcadBrowserDriver } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME,
  ORCAD_BROWSER_DRIVER_DIRNAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  ORCAD_INSTALL_COMPLETE_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { quotePosixShell as q } from '../../../shared/shell/launch/shell-argument-quoting'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import { remoteOrcadCoreMatches } from './orcad-remote-legacy-identity'
import { uploadRemoteInstallDirectory } from './remote-install-transfers'
import { acquireInstallLock } from './remote-install-lock'
import { abandonInstall } from './remote-versioned-install'
import { ORCAD_FENCE_OWNER_FILENAME } from '../activation/orcad-activation-fence-scope'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadRemoteExecTarget } from './orcad-remote-runtime-control'
import { orcadSlotDir } from '../activation/orcad-recovery-slot'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'

type Driver = NonNullable<ReturnType<typeof materializedOrcadBrowserDriver>>

export async function uploadRequiredOrcadBundle(
  { conn, host, localOrcadDir, signal }: OrcadRemoteExecTarget & { localOrcadDir: string },
  remoteDir: string
): Promise<void> {
  const hasOptionalPayload = await access(join(localOrcadDir, ORCAD_BROWSER_DRIVER_DIRNAME)).then(
    () => true,
    () => false
  )
  if (!hasOptionalPayload) {
    return uploadRemoteInstallDirectory(conn, localOrcadDir, remoteDir, host, { signal })
  }
  // Keep fresh core transfers independent of optional bytes, with no copies on the usual cache volume.
  const stage = await mkdtemp(join(dirname(localOrcadDir), '.orcad-core-'))
  try {
    const filenames = await listOrcadArtifactFilenames(localOrcadDir)
    for (const name of filenames) {
      signal?.throwIfAborted()
      const source = join(localOrcadDir, name)
      const destination = join(stage, name)
      await mkdir(dirname(destination), { recursive: true })
      await link(source, destination).catch((error: unknown) => {
        if (!isHardLinkUnsupported(error)) {
          throw error
        }
        return copyFile(source, destination)
      })
    }
    await uploadRemoteInstallDirectory(conn, stage, remoteDir, host, { signal })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

/** Publish optional bytes independently of the required install and activation. */
export async function topUpOrcadBrowserDriver(
  options: OrcadRemoteExecTarget & { remoteHome: string; localOrcadDir: string },
  fullVersion: string
): Promise<void> {
  const driver = materializedOrcadBrowserDriver(options.localOrcadDir)
  if (driver?.version !== fullVersion) {
    return
  }
  const slot = orcadSlotDir(options, fullVersion)
  if ((await checkBrowser(options, slot, driver, fullVersion)) === 'VERIFIED') {
    return
  }
  const { conn, host, signal } = options
  const owner = { fileName: ORCAD_FENCE_OWNER_FILENAME, token: randomUUID() }
  await acquireInstallLock(conn, slot, host, { owner, signal })
  let release = true
  try {
    if (
      (await checkBrowser(options, slot, driver, fullVersion)) === 'VERIFIED' ||
      !(await remoteOrcadCoreMatches(options, slot, fullVersion))
    ) {
      return
    }
    const source = join(options.localOrcadDir, ORCAD_BROWSER_DRIVER_DIRNAME)
    if (
      !(await cachedBrowserMatches(options.localOrcadDir, driver)) ||
      (await readdir(source)).length !== 2
    ) {
      throw new Error('The local Orca browser payload changed before transfer')
    }
    // Lock release and takeover both reclaim the owned staging bytes.
    const staging = joinRemotePath(host, slot, RELAY_INSTALL_LOCK_NAME, owner.token)
    const payload = joinRemotePath(host, staging, ORCAD_BROWSER_DRIVER_DIRNAME)
    await uploadRemoteInstallDirectory(conn, source, payload, host, { signal })
    await checkBrowser(options, slot, driver, fullVersion, { staging, owner })
  } catch (error) {
    release = !isUnconfirmedSshCommandTermination(error)
    throw error
  } finally {
    if (release) {
      await abandonInstall(conn, slot, host, owner)
    }
  }
}

export async function topUpServingOrcadBrowserDriver(
  options: OrcadRemoteExecTarget & { remoteHome: string; localOrcadDir: string },
  version: string
): Promise<void> {
  await topUpOrcadBrowserDriver(options, version).catch((error: unknown) => {
    options.signal?.throwIfAborted()
    console.warn('[orcad-install] Could not add the optional browser driver:', error)
  })
}

async function checkBrowser(
  { conn, host, signal }: OrcadRemoteExecTarget,
  slot: string,
  { filename, sha256 }: Driver,
  version: string,
  publish?: { staging: string; owner: InstallLockOwnerFile }
): Promise<string> {
  const dest = joinRemotePath(host, slot, ORCAD_BROWSER_DRIVER_DIRNAME)
  const marker = joinRemotePath(host, slot, ORCAD_VERSION_FILENAME)
  const sentinel = joinRemotePath(host, slot, ORCAD_INSTALL_COMPLETE_FILENAME)
  const stage = publish ? joinRemotePath(host, publish.staging, ORCAD_BROWSER_DRIVER_DIRNAME) : ''
  const owner = publish
    ? joinRemotePath(host, slot, RELAY_INSTALL_LOCK_NAME, publish.owner.fileName)
    : ''
  const command = isWindowsRemoteHost(host)
    ? orcadWindowsSlotOpCommand(host, slot, 'browser-driver', [
        dest,
        filename,
        marker,
        sentinel,
        version,
        ...(publish ? [stage, sha256, owner, publish.owner.token] : [])
      ])
    : [
        `browser_valid() { dir="$1"; browser="$dir"/${q(filename)}; receipt="$dir"/${q(ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME)};`,
        '[ -d "$dir" ] && [ ! -L "$dir" ] && [ -f "$browser" ] && [ ! -L "$browser" ] &&',
        '[ -f "$receipt" ] && [ ! -L "$receipt" ] && { [ -n "$2" ] || [ -x "$browser" ]; } || return 1;',
        `expected=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' "$receipt") || exit 1;`,
        '[ "${#expected}" = 64 ] && { [ -z "$2" ] || [ "$expected" = "$2" ]; } || return 1;',
        'digest=$(sha256sum "$browser" 2>/dev/null || shasum -a 256 "$browser") || exit 1;',
        '[ "${digest%% *}" = "$expected" ]; };',
        `slot_matches() { [ -d ${q(slot)} ] && [ ! -L ${q(slot)} ] && [ -f ${q(sentinel)} ] &&`,
        `[ ! -L ${q(sentinel)} ] && [ -f ${q(marker)} ] && [ ! -L ${q(marker)} ] &&`,
        `[ "$(cat ${q(marker)})" = ${q(version)} ]; };`,
        'slot_matches || exit 1;',
        `if browser_valid ${q(dest)} ''; then echo VERIFIED; exit 0; fi;`,
        ...(publish
          ? [
              `browser_valid ${q(stage)} ${q(sha256)} && chmod 755 ${q(joinRemotePath(host, stage, filename))} || exit 1;`,
              `slot_matches && [ "$(cat ${q(owner)})" = ${q(publish.owner.token)} ] || exit 1;`,
              `if [ -e ${q(dest)} ] || [ -L ${q(dest)} ]; then mv ${q(dest)} ${q(joinRemotePath(host, publish.staging, '.invalid'))} || exit 1; fi;`,
              `mv -n ${q(stage)} ${q(`${slot}/`)} && [ ! -e ${q(stage)} ] && echo VERIFIED`
            ]
          : ['echo PARTIAL'])
      ].join(' ')
  const result = (await execHostCommand(conn, host, command, { signal })).trim()
  if (publish && result !== 'VERIFIED') {
    throw new Error('The installed Orca browser driver could not be verified')
  }
  return result
}
