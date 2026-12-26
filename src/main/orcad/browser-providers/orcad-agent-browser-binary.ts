import { accessSync, constants, statSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import {
  agentBrowserDependencyBinaryPath,
  orcadAgentBrowserNativeName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { installSiblingDir } from '../../../shared/runtime/install-sibling-require'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir
} from '../../worker-threads/worker-thread-entry-path'

/** A slot carries only its own target's driver, so trying both libc names needs no libc probe. */
function hostLibcs(): ('glibc' | 'musl')[] {
  return platform() === 'linux' ? ['glibc', 'musl'] : ['glibc']
}

export function resolveOrcadAgentBrowserBinary(configuredPath?: string): string | null {
  const checkoutRoot = resolveDevCheckoutRoot(currentWorkerEntryLayout(__dirname))
  // A relative or Electron argv[1] is not an entry script; fall back to the install dir, never process.cwd().
  const entryDir = resolveEntryScriptDir() ?? installSiblingDir(dirname(__filename))
  const candidates = hostLibcs().flatMap((libc) => [
    join(entryDir, orcadAgentBrowserNativeName(platform(), arch(), libc)),
    ...(checkoutRoot
      ? [join(checkoutRoot, ...agentBrowserDependencyBinaryPath(platform(), arch(), libc))]
      : [])
  ])
  // Cross-platform installs can omit the host driver. Never search PATH or the workspace.
  if (configuredPath && isAbsolute(configuredPath)) {
    candidates.push(configuredPath)
  }
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) {
        continue
      }
      accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
      return candidate
    } catch {
      // Keep searching; a copied but non-executable binary is not a provider.
    }
  }
  return null
}
