import { accessSync, constants, existsSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { dirname, join } from 'node:path'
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

export type OrcadAgentBrowserCandidateOptions = {
  entryDir: string
  checkoutRoot: string | null
  platformName?: NodeJS.Platform
  architecture?: string
}

export function orcadAgentBrowserCandidates({
  entryDir,
  checkoutRoot,
  platformName = platform(),
  architecture = arch()
}: OrcadAgentBrowserCandidateOptions): string[] {
  // A slot carries only its own target's driver, so trying both libc names needs no libc probe.
  const libcs: ('glibc' | 'musl')[] = platformName === 'linux' ? ['glibc', 'musl'] : ['glibc']
  return libcs.flatMap((libc) => [
    join(entryDir, orcadAgentBrowserNativeName(platformName, architecture, libc)),
    // The bare-server tarball installs the driver into the orcad slot's node_modules, not beside the entry.
    join(entryDir, ...agentBrowserDependencyBinaryPath(platformName, architecture, libc)),
    ...(checkoutRoot
      ? [join(checkoutRoot, ...agentBrowserDependencyBinaryPath(platformName, architecture, libc))]
      : [])
  ])
}

export function resolveOrcadAgentBrowserBinary(): string | null {
  const checkoutRoot = resolveDevCheckoutRoot(currentWorkerEntryLayout(__dirname))
  // A relative or Electron argv[1] is not an entry script; fall back to the install dir, never process.cwd().
  const entryDir = resolveEntryScriptDir() ?? installSiblingDir(dirname(__filename))
  for (const candidate of orcadAgentBrowserCandidates({ entryDir, checkoutRoot })) {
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
