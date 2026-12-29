import { access, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isBunCompiledExecutable } from '../../../../shared/runtime/bun-compiled-executable'
import {
  ORCAD_RUNTIME_FALLBACK_FILENAME,
  orcadRuntimePairOf,
  parseOrcadRuntimeFallbackState
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import {
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  orcadNodeRuntimeRelativePath
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { nodeRuntimeAsset } from '../../../../shared/node-runtime/node-runtime-pin'

const SLOT_PREFIX = 'orcad-'

export type NodePartnerDaemonHost = { entryPath: string; execPath: string }

/** Sharing the Node server's daemon keeps terminals alive when a host switches between Bun and Node. */
export async function resolveNodePartnerDaemonHost(
  entryFileName = 'daemon-entry.js'
): Promise<NodePartnerDaemonHost | null> {
  return process.platform === 'linux' && isBunCompiledExecutable()
    ? readNodePartner(dirname(process.execPath), entryFileName)
    : null
}

async function readNodePartner(
  slot: string,
  entryFileName: string
): Promise<NodePartnerDaemonHost | null> {
  const root = dirname(slot)
  try {
    const state = parseOrcadRuntimeFallbackState(
      await readFile(join(root, ORCAD_RUNTIME_FALLBACK_FILENAME), 'utf8')
    )
    const pair = state && orcadRuntimePairOf(state, basename(slot).slice(SLOT_PREFIX.length))
    if (!pair) {
      return null
    }
    const directory = join(root, `${SLOT_PREFIX}${pair.node}`)
    const target = (await readFile(join(directory, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim()
    const pin = (await readFile(join(directory, ORCAD_NODE_RUNTIME_MARKER_FILENAME), 'utf8')).trim()
    // The marker becomes a path segment, so it must be the exact pinned runtime.
    if (nodeRuntimeAsset(target)?.executableSha256 !== pin) {
      return null
    }
    const execPath = join(directory, ...orcadNodeRuntimeRelativePath(target, pin))
    await access(execPath)
    return { entryPath: join(directory, entryFileName), execPath }
  } catch {
    // A Bun server without a usable Node partner runs its own daemon, as it always has.
    return null
  }
}
