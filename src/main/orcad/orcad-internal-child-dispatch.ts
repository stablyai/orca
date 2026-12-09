import process from 'node:process'
import type { OrcaInternalChildName } from '../../shared/runtime/orcad-internal-child'

export async function dispatchOrcadInternalMainChild(
  childName: Exclude<OrcaInternalChildName, 'cli'>,
  remainingArgs: readonly string[]
): Promise<void> {
  // Normalize argv so each child entry sees the standard `[execPath, entryName, ...args]` layout.
  process.argv = [process.argv[0] ?? 'orcad', childName, ...remainingArgs]
  switch (childName) {
    case 'daemon-entry':
      await import('../daemon/daemon-entry')
      return
    case 'daemon-relay-entry':
      await import('../daemon/daemon-relay-entry')
      return
    case 'session-scanner-service-entry':
      await import('../ai-vault/scan-service/session-scanner-service-entry')
      return
    case 'computer-sidecar':
      await import('../computer/computer-sidecar')
      break
  }
}
