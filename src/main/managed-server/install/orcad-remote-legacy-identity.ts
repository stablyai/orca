import {
  ORCAD_INSTALL_COMPLETE_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadAgentBrowserTargetName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { quotePosixShell as q } from '../../../shared/shell/launch/shell-argument-quoting'
import { listOrcadArtifactFilenames } from '../../orcad/artifact-slots/orcad-artifact-identity'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { orcadSlotDir } from '../activation/orcad-recovery-slot'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import { execOrcadRemoteOr, type OrcadRemoteExecTarget } from './orcad-remote-runtime-control'
import { orcadLivenessProbeCommand, parseOrcadLiveness } from './orcad-remote-launch'
import type { OrcadHostTransport } from './orcad-host-transport'
import { remoteSha256Command } from './remote-sha256-command'

type CoreProof = { key: string; files: string[]; signature: string }

const activeProofs = new WeakMap<OrcadHostTransport, CoreProof>()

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
  const { conn, host } = options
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
  const generation = conn.getConnectGeneration()
  const { activatedAt, activeAppVersion } = record
  const key = JSON.stringify([generation, slot, activatedAt, activeAppVersion, candidateVersion])
  const live =
    parseOrcadLiveness(await execOrcadRemoteOr(options, orcadLivenessProbeCommand(host, slot))) ===
    'LIVE'
  const previous = activeProofs.get(conn)
  activeProofs.delete(conn)
  const proof = live && activatedAt && previous?.key === key ? previous : undefined
  const files = proof?.files ?? (await listOrcadArtifactFilenames(options.localOrcadDir))
  // Only the already-running generation can omit the old optional file; stopped slots retain old startup checks.
  const result = await inspectOrcadCore(options, slot, active, files, {
    browser: live ? '-' : orcadAgentBrowserTargetName(options.target),
    signature: live && activatedAt ? (proof?.signature ?? 'new') : '-'
  })
  const match = /^VERIFIED ([a-f0-9]{64})(?: ([a-f0-9]{64}))?$/u.exec(result)
  const verified =
    result === 'UNCHANGED' ? proof : match?.[1].slice(0, 12) === candidateVersion.split('+')[1]
  if (!verified) {
    return null
  }
  const current = await readOrcadActivationRecord(options)
  if (
    current.active !== active ||
    current.activatedAt !== activatedAt ||
    current.activeAppVersion !== options.appVersion ||
    conn.getConnectGeneration() !== generation
  ) {
    return null
  }
  const next = result === 'UNCHANGED' ? proof : match?.[2] && { key, files, signature: match[2] }
  if (next) {
    activeProofs.set(conn, next)
  }
  return active
}

export async function remoteOrcadCoreMatches(
  options: OrcadRemoteExecTarget & { localOrcadDir: string },
  slot: string,
  version: string
): Promise<boolean> {
  const files = await listOrcadArtifactFilenames(options.localOrcadDir)
  const result = await inspectOrcadCore(options, slot, version, files)
  const hash = /^VERIFIED ([a-f0-9]{64})$/u.exec(result)?.[1]
  return hash !== undefined && version.endsWith(`+${hash.slice(0, 12)}`)
}

async function inspectOrcadCore(
  options: OrcadRemoteExecTarget,
  slot: string,
  installedVersion: string,
  files: string[],
  { browser = '-', signature = '-' }: { browser?: string; signature?: string } = {}
): Promise<string> {
  const { host } = options
  const marker = q(ORCAD_VERSION_FILENAME)
  const sentinel = q(ORCAD_INSTALL_COMPLETE_FILENAME)
  const params = [slot, installedVersion, browser, signature, ...files]
  const command = isWindowsRemoteHost(host)
    ? orcadWindowsSlotOpCommand(host, slot, 'core-hash', params)
    : [
        `[ -d ${q(slot)} ] && [ ! -L ${q(slot)} ] && cd ${q(slot)} &&`,
        `[ -f ${marker} ] && [ ! -L ${marker} ] && [ "$(cat ${marker})" = ${q(installedVersion)} ] &&`,
        `[ -f ${sentinel} ] && [ ! -L ${sentinel} ] || exit 1;`,
        ...(browser === '-' ? [] : [`[ -f ${q(browser)} ] && [ ! -L ${q(browser)} ] || exit 1;`]),
        `set -- ${files.map(q).join(' ')};`,
        'for file do [ -f "$file" ] && [ ! -L "$file" ] || exit 1; done;',
        ...(signature !== '-'
          ? [
              'fingerprint() { stats=$(stat -c \'%d:%i:%s:%f:%y:%z\' "$@" 2>/dev/null || stat -f \'%d:%i:%z:%p:%.9Fm:%.9Fc\' "$@") || return 1;',
              `printf '%s\\n' "$stats" | ${remoteSha256Command('-')}; };`,
              'before=$(fingerprint "$@") || before=;',
              `if [ "$before" = ${q(signature)} ]; then echo UNCHANGED; exit 0; fi;`
            ]
          : []),
        // Keep success out of the pipe so a partial read cannot produce an accepted digest.
        `exec 3>&1; digest=$( { cat "$@" && printf 'VERIFIED ' >&3; } | ${remoteSha256Command('-')} );`,
        signature !== '-'
          ? 'if [ -z "$before" ]; then printf "%s\\n" "$digest"; elif [ "$before" = "$(fingerprint "$@")" ]; then printf "%s %s\\n" "$digest" "$before"; else exit 1; fi'
          : 'printf "%s\\n" "$digest"'
      ].join(' ')
  const result = await execOrcadRemoteOr(options, command)
  options.signal?.throwIfAborted()
  return result.trim()
}
