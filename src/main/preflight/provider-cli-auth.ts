import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import {
  execCommandInWslOrThrow,
  execLocalPreflightCommandOrThrow
} from '../ipc/preflight/preflight-command-exec'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'

type ProviderCliTarget = { wslTarget?: WslPreflightTarget; binary?: string }

// Local auth uses the verified binary, bypassing dead PATH shims; WSL resolves inside its guest.
async function checkAuth(
  command: 'gh' | 'glab',
  { wslTarget, binary }: ProviderCliTarget
): Promise<boolean> {
  try {
    await (wslTarget
      ? execCommandInWslOrThrow(wslTarget, `${quotePosixShell(command)} auth status`)
      : execLocalPreflightCommandOrThrow(binary ?? command, ['auth', 'status'], {
          configuredProxy: true,
          terminationBarrier: true
        }))
    return true
  } catch (error) {
    if (error instanceof Error && 'timedOut' in error && error.timedOut === true) {
      return false
    }
    // Some partial auth failures report success for another account or host.
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    return (
      output.includes('Logged in') || (command === 'gh' && output.includes('Active account: true'))
    )
  }
}

export function isGhAuthenticated(target: ProviderCliTarget): Promise<boolean> {
  return checkAuth('gh', target)
}

export function isGlabAuthenticated(target: ProviderCliTarget): Promise<boolean> {
  return checkAuth('glab', target)
}
