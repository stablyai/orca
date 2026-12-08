import type { LocalPtySessionMetadata } from '../pty-transport-types'

const localPtyEffectiveShellById = new Map<string, string>()

export function rememberLocalPtyEffectiveShell(ptyId: string, shell: string | undefined): void {
  if (shell) {
    localPtyEffectiveShellById.set(ptyId, shell)
  }
}

export function getRememberedLocalPtyEffectiveShell(ptyId: string): string | undefined {
  return localPtyEffectiveShellById.get(ptyId)
}

export function forgetLocalPtyEffectiveShell(ptyId: string): void {
  localPtyEffectiveShellById.delete(ptyId)
}

export function createLocalPtySessionMetadataTracker(args: {
  connectionId: string | null | undefined
  cwd?: string
  initialShell?: string
}) {
  let effectiveShell = args.initialShell
  return {
    noteEffectiveShell(shell: string): void {
      effectiveShell = shell
    },
    onBind(ptyId: string): void {
      if (!args.connectionId) {
        rememberLocalPtyEffectiveShell(ptyId, effectiveShell)
      }
    },
    onExit(ptyId: string | null): void {
      if (ptyId) {
        forgetLocalPtyEffectiveShell(ptyId)
      }
    },
    getMetadata(): LocalPtySessionMetadata | null {
      return args.connectionId
        ? null
        : {
            ...(args.cwd ? { cwd: args.cwd } : {}),
            ...(effectiveShell ? { shellOverride: effectiveShell } : {})
          }
    }
  }
}

export function _resetLocalPtyEffectiveShellForTest(): void {
  localPtyEffectiveShellById.clear()
}
