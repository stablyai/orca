import { orcadPosixNodeRuntimeGlobs } from '../../managed-server/install/orcad-node-runtime-globs'
import { WSL_HOOK_RELAY_NO_NODE_EXIT_CODE } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

/** Locate the same Node used by the guest relay without provisioning a runtime. */
export function buildWslExistingNodeSearch(): string[] {
  const [orcadRuntime, orcadMachineRuntimes] = orcadPosixNodeRuntimeGlobs()
  return [
    'n=""',
    `for c in "$(command -v node 2>/dev/null || true)" "$HOME/.nvm/versions/node"/*/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.local/bin/node" ${orcadRuntime} ${orcadMachineRuntimes}; do`,
    '  [ -n "$c" ] && [ -x "$c" ] || continue',
    `  if "$c" -e 'process.exit(Number(process.versions.node.split(".")[0])>=18?0:1)' 2>/dev/null; then`,
    '    n="$c"',
    '    break',
    '  fi',
    'done',
    `[ -n "$n" ] || exit ${WSL_HOOK_RELAY_NO_NODE_EXIT_CODE}`
  ]
}
