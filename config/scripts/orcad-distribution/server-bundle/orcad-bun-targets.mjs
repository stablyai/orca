// Bun compiles standalone servers for these targets only. The Node-mode target list (SERVER_TARGETS) is wider: riscv64
// has no Bun compilation target and ships as a Node slot from `pnpm build:orcad-template --targets linux-riscv64-glibc`.
import { SERVER_TARGETS } from '../../../../src/shared/node-runtime/node-runtime-pin.ts'

export const SERVER_TARGET_TO_BUN_TARGET = Object.freeze({
  'darwin-arm64': 'bun-darwin-arm64',
  'darwin-x64': 'bun-darwin-x64-baseline',
  'linux-arm64-glibc': 'bun-linux-arm64',
  'linux-x64-glibc': 'bun-linux-x64-baseline',
  'linux-arm64-musl': 'bun-linux-arm64-musl',
  'linux-x64-musl': 'bun-linux-x64-musl-baseline',
  'win32-arm64': 'bun-windows-arm64',
  'win32-x64': 'bun-windows-x64-baseline'
})

/** The Bun `--target` for a server target, or null when Bun cannot build it. */
export function bunTargetForServerTarget(serverTarget) {
  return SERVER_TARGET_TO_BUN_TARGET[serverTarget] ?? null
}

/** Server targets a standalone Bun build can produce, in SERVER_TARGETS order. */
export const BUN_STANDALONE_SERVER_TARGETS = Object.freeze(
  SERVER_TARGETS.filter((target) => bunTargetForServerTarget(target) !== null)
)
