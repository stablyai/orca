// POSIX shell command builders for probing and promoting the content-addressed Node runtime store.
import {
  pinnedNodeRuntimeAsset,
  NODE_RUNTIME_PIN,
  nodeRuntimeAssetVersion,
  nodeRuntimeExecutablePath,
  type NodeRuntimeTarget
} from '#shared/node-runtime/node-runtime-pin'
import {
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME
} from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { remoteSha256Command } from '../remote-sha256-command'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import { assertPosixOrcadHost } from '../orcad-remote-host-support'
import {
  REMOTE_NODE_RUNTIME_EXIT_PREFIX,
  REMOTE_NODE_RUNTIME_MISSING,
  REMOTE_NODE_RUNTIME_NOEXEC,
  REMOTE_NODE_RUNTIME_READY,
  REMOTE_NODE_RUNTIME_SELFTEST_FAILED,
  REMOTE_NODE_RUNTIME_VERIFIED_MARKER
} from './orcad-remote-node-runtime-report'
import {
  windowsNodeRuntimePresentCommand,
  windowsNodeRuntimeProbeCommand
} from './orcad-remote-node-runtime-windows'

const VERIFIED_MARKER = REMOTE_NODE_RUNTIME_VERIFIED_MARKER

export function nodeRuntimeStoreDir(
  host: RemoteHostPlatform,
  storeParent: string,
  target: NodeRuntimeTarget,
  expectedExecutableSha256?: string
): string {
  if (expectedExecutableSha256 !== undefined && !/^[a-f0-9]{64}$/.test(expectedExecutableSha256)) {
    throw new Error('Invalid SHA-256 for the Orca Node runtime.')
  }
  const sha256 = expectedExecutableSha256 ?? pinnedNodeRuntimeAsset(target).executableSha256
  return joinRemotePath(
    host,
    storeParent,
    ORCAD_RUNTIMES_DIRNAME,
    `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${sha256}`
  )
}

export function remoteNodeRuntimeDir(
  host: RemoteHostPlatform,
  slotDir: string,
  target: NodeRuntimeTarget,
  expectedExecutableSha256?: string
): string {
  return nodeRuntimeStoreDir(host, remoteDirname(slotDir, host), target, expectedExecutableSha256)
}

export function posixNodeRuntimeExecutable(host: RemoteHostPlatform, runtimeDir: string): string {
  return joinRemotePath(host, runtimeDir, ...ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/'))
}

/** Detect noexec stores before downloading or uploading the archive. */
export function createExecProbedStageCommand(host: RemoteHostPlatform, stageDir: string): string {
  const stage = quotePosixShell(stageDir)
  const probe = quotePosixShell(joinRemotePath(host, stageDir, '.exec-probe'))
  return (
    // Upload diagnoses full disks if this probe cannot be written.
    `mkdir -p ${stage} && { if printf '#!/bin/sh\\necho ok\\n' > ${probe} 2>/dev/null && chmod 700 ${probe}; then ` +
    `orca_x=$(${probe} 2>&1); orca_x_status=$?; rm -f ${probe}; ` +
    `[ "$orca_x_status" = 0 ] || { echo ${REMOTE_NODE_RUNTIME_NOEXEC}; ` +
    `echo "${REMOTE_NODE_RUNTIME_EXIT_PREFIX}$orca_x_status"; printf '%s\\n' "$orca_x" | head -c 2000; }; ` +
    `else rm -f ${probe}; fi; }`
  )
}

export function probeRemoteNodeRuntimeCommand(
  host: RemoteHostPlatform,
  runtimeDir: string,
  target: NodeRuntimeTarget,
  expectedExecutableSha256?: string,
  expectedNodeVersion?: string
): string {
  if (isWindowsRemoteHost(host)) {
    return windowsNodeRuntimeProbeCommand(runtimeDir, target)
  }
  const sha256 = expectedExecutableSha256 ?? pinnedNodeRuntimeAsset(target).executableSha256
  const executable = quotePosixShell(posixNodeRuntimeExecutable(host, runtimeDir))
  const verified = quotePosixShell(joinRemotePath(host, runtimeDir, VERIFIED_MARKER))
  const versionCheck =
    expectedNodeVersion === undefined
      ? ''
      : ` && version=$(${executable} --version 2>/dev/null) && [ "$version" = ${quotePosixShell(`v${expectedNodeVersion}`)} ]`
  return (
    `if [ -f ${verified} ] && [ -x ${executable} ] && ` +
    `[ "$(${remoteSha256Command(executable)})" = ${quotePosixShell(sha256)} ]${versionCheck}; ` +
    `then echo ${REMOTE_NODE_RUNTIME_READY}; else echo ${REMOTE_NODE_RUNTIME_MISSING}; fi`
  )
}

/** Warm checks skip hashing; run also detects execution-policy or library changes. */
export function remoteNodeRuntimePresentCommand(
  host: RemoteHostPlatform,
  runtimeDir: string,
  run = false,
  expectedNodeVersion: string = NODE_RUNTIME_PIN.version
): string {
  if (isWindowsRemoteHost(host)) {
    return windowsNodeRuntimePresentCommand(runtimeDir, run)
  }
  const executable = quotePosixShell(
    joinRemotePath(host, runtimeDir, ...ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/'))
  )
  const verified = quotePosixShell(joinRemotePath(host, runtimeDir, VERIFIED_MARKER))
  const ready = run
    ? `{ orca_rt_out=$(${executable} --version 2>&1); orca_rt_status=$?; ` +
      `if [ "$orca_rt_status" -eq 0 ] && [ "$orca_rt_out" = ${quotePosixShell(`v${expectedNodeVersion}`)} ]; then echo ${REMOTE_NODE_RUNTIME_READY}; ` +
      `else echo ${REMOTE_NODE_RUNTIME_SELFTEST_FAILED}; echo "${REMOTE_NODE_RUNTIME_EXIT_PREFIX}$orca_rt_status"; ` +
      `printf '%s\\n' "$orca_rt_out" | head -c 4000; fi; }`
    : `echo ${REMOTE_NODE_RUNTIME_READY}`
  return (
    `if [ -f ${verified} ] && [ -x ${executable} ]; ` +
    `then ${ready}; else echo ${REMOTE_NODE_RUNTIME_MISSING}; fi`
  )
}

/** File-by-file publication permits concurrent installers to replace only identical verified bytes. */
export function promoteRemoteNodeRuntimeCommand(
  host: RemoteHostPlatform,
  args: {
    stageDir: string
    archive: string
    runtimeDir: string
    target: NodeRuntimeTarget
    token: string
    /** Promote an already-extracted local binary instead of extracting an upstream archive. */
    bundledExecutablePath?: string
    expectedExecutableSha256?: string
    expectedNodeVersion?: string
    keepPresent?: boolean
  }
): string {
  assertPosixOrcadHost(host)
  const asset = pinnedNodeRuntimeAsset(args.target)
  const expectedSha256 = args.expectedExecutableSha256 ?? asset.executableSha256
  const expectedVersion = args.expectedNodeVersion ?? nodeRuntimeAssetVersion(asset)
  const member = nodeRuntimeExecutablePath(args.target, asset.archive)
  const stage = quotePosixShell(args.stageDir)
  const stagedBinary = args.bundledExecutablePath
    ? quotePosixShell(joinRemotePath(host, args.stageDir, 'node'))
    : quotePosixShell(joinRemotePath(host, args.stageDir, ...member.split('/')))
  const prepareStep = args.bundledExecutablePath
    ? `cp -- ${quotePosixShell(args.bundledExecutablePath)} ${stagedBinary} || { echo ORCA_NODE_RUNTIME_EXTRACT_FAILED; exit 1; }`
    : `tar -xzf ${quotePosixShell(joinRemotePath(host, args.stageDir, args.archive))} ${quotePosixShell(member)} || { echo ORCA_NODE_RUNTIME_EXTRACT_FAILED; exit 1; }`
  const binDir = quotePosixShell(joinRemotePath(host, args.runtimeDir, 'bin'))
  const temporary = quotePosixShell(
    joinRemotePath(host, args.runtimeDir, 'bin', `node.${args.token}`)
  )
  const executable = quotePosixShell(posixNodeRuntimeExecutable(host, args.runtimeDir))
  const verified = quotePosixShell(joinRemotePath(host, args.runtimeDir, VERIFIED_MARKER))
  return [
    `cd ${stage} || exit 1`,
    prepareStep,
    `[ "$(${remoteSha256Command(stagedBinary)})" = ${quotePosixShell(expectedSha256)} ] || { echo ORCA_NODE_RUNTIME_HASH_MISMATCH; exit 1; }`,
    `chmod 755 ${stagedBinary}`,
    // Execution detects noexec/libc failures; exit 0 preserves loader diagnostics for classification.
    `{ orca_rt_out=$(${stagedBinary} --version 2>&1); orca_rt_status=$?; ` +
      `[ "$orca_rt_status" -eq 0 ] && [ "$orca_rt_out" = ${quotePosixShell(`v${expectedVersion}`)} ] || ` +
      `{ echo ${REMOTE_NODE_RUNTIME_SELFTEST_FAILED}; echo "${REMOTE_NODE_RUNTIME_EXIT_PREFIX}$orca_rt_status"; ` +
      `printf '%s\\n' "$orca_rt_out" | head -c 4000; exit 0; }; }`,
    ...(args.keepPresent
      ? [
          `{ { [ ! -e ${executable} ] && [ ! -L ${executable} ]; } || { echo ORCA_NODE_RUNTIME_KEPT; exit 1; }; }`
        ]
      : []),
    `mkdir -p ${binDir}`,
    `mv -f ${stagedBinary} ${temporary}`,
    `mv -f ${temporary} ${executable}`,
    `: > ${verified}`,
    `echo ${REMOTE_NODE_RUNTIME_READY}`
  ].join(' && ')
}

/** Keep rechecking and promotion in one command covered by the host lock release. */
export function recheckAndPromoteRemoteNodeRuntimeCommand(
  host: RemoteHostPlatform,
  args: Parameters<typeof promoteRemoteNodeRuntimeCommand>[1]
): string {
  const probe = probeRemoteNodeRuntimeCommand(
    host,
    args.runtimeDir,
    args.target,
    args.expectedExecutableSha256,
    args.expectedNodeVersion
  )
  return (
    `if [ "$(${probe})" = ${REMOTE_NODE_RUNTIME_READY} ]; then echo ${REMOTE_NODE_RUNTIME_READY}; ` +
    `else ${promoteRemoteNodeRuntimeCommand(host, args)}; fi`
  )
}
