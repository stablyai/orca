import {
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { ORCAD_MACHINE_HOMES_DIRNAME } from '../host-state/orcad-machine-home'

const WSL_PINNED_RUNTIME_CACHE_DIR = '.cache/orca'

/** POSIX shell glob words for orcad's pinned Node runtimes; machine homes may hold other architectures, so callers must self-test each match. */
export function orcadPosixNodeRuntimeGlobs(): [string, string] {
  const store = `${RELAY_REMOTE_DIR}/${ORCAD_RUNTIMES_DIRNAME}/${ORCAD_NODE_RUNTIME_DIR_PREFIX}`
  const executable = `/${ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${ORCAD_MACHINE_HOMES_DIRNAME}/`
  return [
    `"$HOME"/${quotePosixShell(store)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(store)}*${quotePosixShell(executable)}`
  ]
}

/** POSIX shell glob word for WSL's cached pinned Node runtime (`wsl-pinned-runtime.ts`). */
export function wslCachePosixNodeRuntimeGlob(): string {
  const store = `${WSL_PINNED_RUNTIME_CACHE_DIR}/${ORCAD_RUNTIMES_DIRNAME}/${ORCAD_NODE_RUNTIME_DIR_PREFIX}`
  const executable = `/${ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE}`
  return `"$HOME"/${quotePosixShell(store)}*${quotePosixShell(executable)}`
}

/** POSIX shell glob words for installed standalone Bun `orcad` slots (used by stdio bridge when no Node store is present). */
export function orcadPosixStandaloneBinaryGlobs(): [string, string] {
  const base = `${RELAY_REMOTE_DIR}/`
  const executable = `/${ORCAD_STANDALONE_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${ORCAD_MACHINE_HOMES_DIRNAME}/`
  return [
    `"$HOME"/${quotePosixShell(base)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(base)}*${quotePosixShell(executable)}`
  ]
}
