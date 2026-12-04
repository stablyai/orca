import {
  orcadPosixNodeRuntimeGlobs,
  orcadPosixStandaloneBinaryGlobs
} from '../../managed-server/install/orcad-node-runtime-globs'
import { WSL_HOOK_RELAY_NO_NODE_EXIT_CODE } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

/** Run with the guest relay’s Node or standalone runtime without provisioning one. */
export function buildWslExistingRuntimeLaunch(shellArgs: string): string[] {
  const [orcadRuntime, orcadMachineRuntimes] = orcadPosixNodeRuntimeGlobs()
  const [standaloneSlots, machineStandaloneSlots] = orcadPosixStandaloneBinaryGlobs()
  return [
    'n=""',
    `for c in "$(command -v node 2>/dev/null || true)" "$HOME/.nvm/versions/node"/*/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.local/bin/node" ${orcadRuntime} ${orcadMachineRuntimes}; do`,
    '  [ -n "$c" ] && [ -x "$c" ] || continue',
    `  if "$c" -e 'process.exit(Number(process.versions.node.split(".")[0])>=18?0:1)' 2>/dev/null; then`,
    '    n="$c"',
    '    break',
    '  fi',
    'done',
    `if [ -n "$n" ]; then exec "$n" ${shellArgs}; fi`,
    'unset BUN_OPTIONS',
    `for c in ${standaloneSlots} ${machineStandaloneSlots}; do`,
    '  [ -n "$c" ] && [ -x "$c" ] || continue',
    `  if BUN_BE_BUN=1 "$c" --config=/dev/null --no-env-file -e 'process.exit(Number(process.versions.node.split(".")[0])>=18?0:1)' 2>/dev/null; then`,
    `    exec env BUN_BE_BUN=1 "$c" --config=/dev/null --no-env-file ${shellArgs}`,
    '  fi',
    'done',
    `exit ${WSL_HOOK_RELAY_NO_NODE_EXIT_CODE}`
  ]
}
