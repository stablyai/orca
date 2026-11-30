import { accessSync, constants, existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { arch, platform } from 'node:os'
import { dirname, join } from 'node:path'
import {
  agentBrowserDependencyBinaryPath,
  orcadAgentBrowserNativeName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'

/** A slot carries only its own target's driver, so trying both libc names needs no libc probe. */
function hostLibcs(): ('glibc' | 'musl')[] {
  return platform() === 'linux' ? ['glibc', 'musl'] : ['glibc']
}

function agentBrowserCandidates(): string[] {
  return hostLibcs().flatMap((libc) => [
    join(
      dirname(process.argv[1] ?? __filename),
      orcadAgentBrowserNativeName(platform(), arch(), libc)
    ),
    join(process.cwd(), ...agentBrowserDependencyBinaryPath(platform(), arch(), libc))
  ])
}

const USABLE = process.platform === 'win32' ? constants.F_OK : constants.X_OK

export function resolveOrcadAgentBrowserBinary(): string | null {
  for (const candidate of agentBrowserCandidates()) {
    if (!existsSync(candidate)) {
      continue
    }
    try {
      accessSync(candidate, USABLE)
      return candidate
    } catch {
      // Keep searching; a copied but non-executable binary is not a provider.
    }
  }
  return null
}

/** Off the main thread's clock: whether a usable driver is there now (one added after startup). */
export async function orcadAgentBrowserBinaryPresent(): Promise<boolean> {
  const usable = await Promise.all(
    agentBrowserCandidates().map((candidate) =>
      access(candidate, USABLE).then(
        () => true,
        () => false
      )
    )
  )
  return usable.includes(true)
}
