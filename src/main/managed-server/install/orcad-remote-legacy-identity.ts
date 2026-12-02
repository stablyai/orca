import {
  ORCAD_INSTALL_COMPLETE_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadAgentBrowserTargetName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { quotePosixShell as q } from '../../../shared/shell/launch/shell-argument-quoting'
import { listOrcadArtifactFilenames } from '../../orcad/artifact-slots/orcad-artifact-identity'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { orcadSlotDir } from '../activation/orcad-recovery-slot'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import type { OrcadRemoteExecTarget } from './orcad-remote-runtime-control'
import { remoteSha256Command } from './remote-sha256-command'

/** A legacy slot includes its root-level browser in the version. Prove the required bytes before reusing it. */
export async function compatibleLegacyOrcadSlot(
  options: OrcadRemoteExecTarget & {
    remoteHome: string
    target: NodeRuntimeTarget
    localOrcadDir: string
    appVersion?: string
  },
  record: OrcadActivationRecord,
  candidateVersion: string
): Promise<string | null> {
  const active = record.active
  if (
    !active ||
    active === candidateVersion ||
    !options.appVersion ||
    options.appVersion !== record.activeAppVersion ||
    !/^0\.1\.0\+[a-f0-9]{12}$/u.test(active) ||
    !/^0\.1\.0\+[a-f0-9]{12}$/u.test(candidateVersion)
  ) {
    return null
  }
  const slot = orcadSlotDir(options, active)
  return (await remoteOrcadCoreMatches(
    options,
    slot,
    active,
    candidateVersion,
    orcadAgentBrowserTargetName(options.target)
  ))
    ? active
    : null
}

export async function remoteOrcadCoreMatches(
  options: OrcadRemoteExecTarget & { localOrcadDir: string },
  slot: string,
  installedVersion: string,
  requiredVersion: string,
  legacyBrowser?: string
): Promise<boolean> {
  const { conn, host, signal } = options
  const filenames = await listOrcadArtifactFilenames(options.localOrcadDir)
  const command = isWindowsRemoteHost(host)
    ? orcadWindowsSlotOpCommand(host, slot, 'core-hash', [
        slot,
        installedVersion,
        legacyBrowser ?? '-',
        ...filenames
      ])
    : [
        `cd ${q(slot)} && [ "$(cat ${q(ORCAD_VERSION_FILENAME)})" = ${q(installedVersion)} ] &&`,
        `[ -f ${q(ORCAD_INSTALL_COMPLETE_FILENAME)} ] || exit 1;`,
        ...(legacyBrowser
          ? [`[ -f ${q(legacyBrowser)} ] && [ ! -L ${q(legacyBrowser)} ] || exit 1;`]
          : []),
        `set -- ${filenames.map(q).join(' ')};`,
        'for file do [ -f "$file" ] && [ ! -L "$file" ] || exit 1; done;',
        // Keep success out of the pipe so a partial read cannot produce an accepted digest.
        `exec 3>&1; digest=$( { cat "$@" && printf 'VERIFIED ' >&3; } | ${remoteSha256Command('-')} );`,
        'printf "%s\\n" "$digest"'
      ].join(' ')
  try {
    const result = await execHostCommand(conn, host, command, { signal })
    const hash = /^VERIFIED ([a-f0-9]{64})$/u.exec(result.trim())?.[1]
    return hash !== undefined && requiredVersion.endsWith(`+${hash.slice(0, 12)}`)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    signal?.throwIfAborted()
    return false
  }
}
