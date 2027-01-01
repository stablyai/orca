import {
  orcadPosixNodeRuntimeGlobs,
  orcadPosixStandaloneBinaryGlobs,
  wslCachePosixNodeRuntimeGlob
} from '../../managed-server/install/node-runtime/orcad-node-runtime-globs'

const NODE_MIN_VERSION_CHECK = `'process.exit(Number(process.versions.node.split(".")[0])>=18?0:1)'`

/** Empty JS module installed alongside launch.sh so AOT binaries prove external script loading before exec. */
export const WSL_GUEST_RUN_SCRIPT_PROBE_NAME = '.run-script-probe.js'

/**
 * POSIX `/bin/sh` lines that exec `$d/<bundleFileName>` using Orca's own runtimes first
 * (pinned Node, then standalone Bun `orcad`), falling back to system Node >= 18.
 * Caller must define `d` as the bundle directory.
 */
export function buildPosixGuestRelayExecLines(
  bundleFileName: string,
  noNodeExitCode: number
): string[] {
  const [orcadRuntime, orcadMachineRuntimes] = orcadPosixNodeRuntimeGlobs()
  const wslCacheRuntime = wslCachePosixNodeRuntimeGlob()
  const [standaloneSlots, machineStandaloneSlots] = orcadPosixStandaloneBinaryGlobs()
  const bundlePath = `"$d/${bundleFileName}"`
  const probePath = `"$d/${WSL_GUEST_RUN_SCRIPT_PROBE_NAME}"`
  return [
    `for c in ${orcadRuntime} ${orcadMachineRuntimes} ${wslCacheRuntime}; do`,
    '  [ -n "$c" ] && [ -x "$c" ] || continue',
    `  if "$c" -e ${NODE_MIN_VERSION_CHECK} </dev/null >/dev/null 2>&1; then`,
    `    exec "$c" ${bundlePath}`,
    '  fi',
    'done',
    `for c in ${standaloneSlots} ${machineStandaloneSlots}; do`,
    '  [ -n "$c" ] && [ -x "$c" ] || continue',
    `  if [ -f "$(dirname "$c")/.aot" ] && [ "$(cat "$(dirname "$c")/.aot" 2>/dev/null)" = "1" ]; then`,
    `    if (unset BUN_OPTIONS BUN_BE_BUN; "$c" --orca-internal-child run-script ${probePath} </dev/null >/dev/null 2>&1); then`,
    '      unset BUN_OPTIONS BUN_BE_BUN',
    `      exec "$c" --orca-internal-child run-script ${bundlePath}`,
    '    fi',
    `  elif (unset BUN_OPTIONS; BUN_BE_BUN=1 "$c" --config=/dev/null --no-env-file -e ${NODE_MIN_VERSION_CHECK} </dev/null >/dev/null 2>&1); then`,
    '    unset BUN_OPTIONS',
    `    exec env BUN_BE_BUN=1 "$c" --config=/dev/null --no-env-file ${bundlePath}`,
    '  fi',
    'done',
    `for c in "$(command -v node 2>/dev/null || true)" "$HOME/.nvm/versions/node"/*/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.local/bin/node"; do`,
    '  [ -n "$c" ] && [ -x "$c" ] || continue',
    `  if "$c" -e ${NODE_MIN_VERSION_CHECK} </dev/null >/dev/null 2>&1; then`,
    `    exec "$c" ${bundlePath}`,
    '  fi',
    'done',
    `exit ${noNodeExitCode}`
  ]
}
