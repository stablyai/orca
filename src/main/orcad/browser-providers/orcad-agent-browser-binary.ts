import { accessSync, constants, existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { arch, platform } from 'node:os'
import { dirname, join } from 'node:path'
import {
  agentBrowserDependencyBinaryPath,
  orcadAgentBrowserNativeName
} from '#shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { installSiblingDir } from '#shared/runtime/install-sibling-require'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir
} from '../../worker-threads/worker-thread-entry-path'

/** A slot carries only its own target's driver, so trying both libc names needs no libc probe. */
function hostLibcs(): ('glibc' | 'musl')[] {
  return platform() === 'linux' ? ['glibc', 'musl'] : ['glibc']
}

function agentBrowserCandidates(): string[] {
  const checkoutRoot = resolveDevCheckoutRoot(currentWorkerEntryLayout(__dirname))
  // A relative or Electron argv[1] is not an entry script; fall back to the install dir, never process.cwd().
  const entryDir = resolveEntryScriptDir() ?? installSiblingDir(dirname(__filename))
  return hostLibcs().flatMap((libc) => [
    join(entryDir, orcadAgentBrowserNativeName(platform(), arch(), libc)),
    ...(checkoutRoot
      ? [join(checkoutRoot, ...agentBrowserDependencyBinaryPath(platform(), arch(), libc))]
      : [])
  ])
}

export function resolveOrcadAgentBrowserBinary(): string | null {
  for (const candidate of agentBrowserCandidates()) {
    if (!existsSync(candidate)) {
      continue
    }
    try {
      accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
      return candidate
    } catch {
      // Keep searching; a copied but non-executable binary is not a provider.
    }
  }
  return null
}

export async function resolveOrcadAgentBrowserBinaryAsync(): Promise<string | null> {
  const mode = process.platform === 'win32' ? constants.F_OK : constants.X_OK
  for (const candidate of agentBrowserCandidates()) {
    try {
      await access(candidate, mode)
      return candidate
    } catch {
      // Keep searching; a missing or non-executable binary is not a provider.
    }
  }
  return null
}
