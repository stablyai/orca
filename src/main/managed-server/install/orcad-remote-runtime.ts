import {
  ORCAD_BUILD_TARGET_FILENAME,
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME,
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME,
  orcadBunRuntimeFilename
} from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '#shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { assertPosixOrcadHost } from './orcad-remote-host-support'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

// Assign the long slot path once to reduce command size on the wire.
function assignOrcadSlot(directory: string): string {
  return `orcad_slot=${quotePosixShell(directory.replace(/\/+$/, ''))}; `
}

// Rollback must still accept legacy single-entry slots; standalone binaries need no script entry.
export function selectOrcadSlotEntryCommand(host: RemoteHostPlatform, directory: string): string {
  assertPosixOrcadHost(host)
  const standalone = `"$orcad_slot"/${quotePosixShell(ORCAD_STANDALONE_POSIX_EXECUTABLE)}`
  const server = `"$orcad_slot"/${quotePosixShell(ORCAD_SERVER_ENTRY_FILENAME)}`
  const launcher = `"$orcad_slot"/${quotePosixShell(ORCAD_LAUNCHER_FILENAME)}`
  return (
    `${assignOrcadSlot(directory)}` +
    `if [ -x ${standalone} ]; then orcad_entry=; ` +
    `elif [ -f ${server} ]; then orcad_entry=${server}; else orcad_entry=${launcher}; fi`
  )
}

/** What the commands below end with when the slot's runtime is gone or cannot be read. */
export const ORCAD_RUNTIME_UNUSABLE_EXIT_CODE = 78

/** Set $orcad_runtime or exit 78; callers decide what an absent marker means. */
export function orcadNodeSlotRuntimeCommand(
  host: RemoteHostPlatform,
  directory: string,
  dirVar?: string
): string {
  assertPosixOrcadHost(host)
  const slotVar = dirVar ?? 'orcad_slot'
  const nodeMarker = `"$${slotVar}"/${quotePosixShell(ORCAD_NODE_RUNTIME_MARKER_FILENAME)}`
  const nodeRuntimePrefix = `"\${${slotVar}%/*}"/${quotePosixShell(
    `${ORCAD_RUNTIMES_DIRNAME}/${ORCAD_NODE_RUNTIME_DIR_PREFIX}`
  )}`
  const nodeExecutable = quotePosixShell(`/${ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE}`)
  return (
    `${dirVar ? '' : assignOrcadSlot(directory)}orcad_node_sha=$(cat ${nodeMarker}) || exit 78; ` +
    // The digest becomes a path segment; reject non-SHA256 values.
    // Leading ( keeps the case pattern parseable inside command substitution.
    'case "$orcad_node_sha" in ("" | *[!0-9a-f]*) exit 78;; esac; ' +
    '[ "${#orcad_node_sha}" -eq 64 ] || exit 78; ' +
    `orcad_runtime=${nodeRuntimePrefix}"$orcad_node_sha"${nodeExecutable}; ` +
    '[ -x "$orcad_runtime" ] || exit 78; '
  )
}

/** Keeps address space small under RLIMIT_AS: undici's WASM memory otherwise reserves 4-9 GiB (#37538).
 * Caps any WASM memory in orcad at 64 MiB. Pinned Node only: older host Node rejects the flag. */
const ORCAD_PINNED_NODE_FLAGS = '--disable-wasm-trap-handler --wasm-max-mem-pages=1024'

/** Also sets $orcad_runtime_flags. Legacy host Node fallback must never hide an incomplete Node or Bun slot. */
export function selectOrcadSlotRuntimeCommand(
  host: RemoteHostPlatform,
  directory: string,
  legacyNodePath: string,
  options: { dirVar?: string } = {}
): string {
  assertPosixOrcadHost(host)
  const inDir = (name: string): string =>
    options.dirVar
      ? `"$${options.dirVar}"/${quotePosixShell(name)}`
      : quotePosixShell(joinRemotePath(host, directory, name))
  const standalone = inDir(ORCAD_STANDALONE_POSIX_EXECUTABLE)
  const nodeMarker = inDir(ORCAD_NODE_RUNTIME_MARKER_FILENAME)
  const runtime = inDir(orcadBunRuntimeFilename(host.os))
  const target = inDir(ORCAD_BUILD_TARGET_FILENAME)
  return (
    // One compound command: launch chains it with && after cd.
    `if [ -x ${standalone} ]; then orcad_runtime=${standalone}; orcad_runtime_flags=; ` +
    `elif [ -e ${nodeMarker} ]; then ${orcadNodeSlotRuntimeCommand(host, directory, options.dirVar)}` +
    `orcad_runtime_flags=${quotePosixShell(ORCAD_PINNED_NODE_FLAGS)}; ` +
    `elif [ -e ${target} ] || [ -e ${runtime} ]; then ` +
    `[ -x ${runtime} ] || exit 78; orcad_runtime=${runtime}; orcad_runtime_flags=; ` +
    `else orcad_runtime=${quotePosixShell(legacyNodePath)}; orcad_runtime_flags=; fi`
  )
}
