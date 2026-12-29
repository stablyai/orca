// Whether the Node an npm-installed CLI runs on can run a release npm would install over it.

import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute } from 'node:path'
import satisfies from 'semver/functions/satisfies'
import validRange from 'semver/ranges/valid'
import { resolveCliCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { createAgentCliCachedLookup, type AgentCliCachedLookup } from './agent-cli-cached-lookup'
import type { OwnAgentCli } from './agent-cli-own-install'

// A version manager's `node` shim stays the same file when the Node behind it changes.
const NODE_VERSION_TTL_MS = 60_000
const nodeVersions = new Map<string, AgentCliCachedLookup<string>>()

/** The Node beside the command, as npm's shims and Orca's launches prefer, else PATH's. */
async function nodeVersionFor({ program, env }: OwnAgentCli): Promise<string | null> {
  const pathEnv = [dirname(program), readWindowsDiscoveryPath(env)].filter(Boolean).join(delimiter)
  const node = await resolveCliCommandAsync('node', { pathEnv, installDirAllowed: () => false })
  if (!isAbsolute(node)) {
    return null
  }
  let lookup = nodeVersions.get(node)
  if (!lookup) {
    lookup = createAgentCliCachedLookup(`${node} version`, async () => {
      const { version } = await readAgentCliVersion({
        program: node,
        cwd: homedir(),
        env: { ...env, ...BACKGROUND_PROBE_NO_INSTALL_ENV }
      })
      if (!version) {
        throw new Error('unreadable')
      }
      return version
    })
    nodeVersions.set(node, lookup)
  }
  return lookup({ onDemandTtlMs: NODE_VERSION_TTL_MS })
}

const SHEBANG_BYTES = 256
const NODE_SHEBANG = /^#!.*[/\s]node(?:\s|$)/

/** npm also installs native binaries and Bun scripts, which `engines.node` says nothing about. */
async function runsOnNode(installedFile: string): Promise<boolean> {
  const file = await open(installedFile, 'r').catch(() => null)
  if (!file) {
    return false
  }
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(SHEBANG_BYTES), 0, SHEBANG_BYTES, 0)
    return NODE_SHEBANG.test(buffer.toString('latin1', 0, bytesRead))
  } catch {
    return false
  } finally {
    await file.close()
  }
}

/** False only when the CLI's Node is known to be outside `range`: npm warns about that and installs anyway. */
export async function cliNodeSatisfies(cli: OwnAgentCli, range: string): Promise<boolean> {
  if (!validRange(range) || !(await runsOnNode(cli.realPath))) {
    return true
  }
  const version = await nodeVersionFor(cli)
  return !version || satisfies(version, range, { includePrerelease: true })
}
