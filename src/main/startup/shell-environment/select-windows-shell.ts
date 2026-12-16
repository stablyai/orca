import { win32 as pathWin32 } from 'node:path'
import {
  resolveEffectiveWindowsPowerShell,
  type WindowsPowerShellImplementation
} from '../../providers/shell-launch/windows/powershell'
import type { DiscoveryResult } from '../../worker-thread-child-process/worker-thread-child-process-protocol'

export function selectWindowsShell(
  { shell, implementation }: { shell: string; implementation?: WindowsPowerShellImplementation },
  resolveGitBashPath: (shell: string) => string | null,
  resolvePowerShellChain: (family: 'powershell.exe' | 'pwsh.exe') => string[]
): Extract<DiscoveryResult, { kind: 'shell' }> {
  const basename = pathWin32.basename(shell).toLowerCase()
  const family = resolveEffectiveWindowsPowerShell({
    shellFamily: basename === 'powershell.exe' || basename === 'pwsh.exe' ? basename : undefined,
    implementation,
    pwshAvailable: true
  })
  if (!family) {
    return { kind: 'shell', shell, gitBashPath: resolveGitBashPath(shell), fallback: null }
  }
  const [profile = 'cmd.exe', ...rest] = resolvePowerShellChain(family)
  const fallback = rest.find((candidate) =>
    /^(?:powershell|pwsh)\.exe$/i.test(pathWin32.basename(candidate))
  )
  return { kind: 'shell', shell: profile, gitBashPath: null, fallback: fallback ?? null }
}
