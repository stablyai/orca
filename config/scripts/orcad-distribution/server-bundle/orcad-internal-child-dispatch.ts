import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import type { OrcaInternalChildName } from '../../../../src/shared/runtime/orcad-internal-child'

declare const __ORCA_ORCAD_STANDALONE__: boolean | undefined

export async function dispatchOrcadInternalMainChild(
  childName: Exclude<OrcaInternalChildName, 'cli'>,
  remainingArgs: readonly string[]
): Promise<void> {
  // Normalize argv so each child entry sees the standard `[execPath, entryName, ...args]` layout.
  process.argv = [process.argv[0] ?? 'orcad', childName, ...remainingArgs]
  switch (childName) {
    case 'daemon-entry':
      await import('../../../../src/main/daemon/daemon-entry')
      return
    case 'daemon-relay-entry':
      await import('../../../../src/main/daemon/daemon-relay-entry')
      return
    case 'session-scanner-service-entry':
      await import('../../../../src/main/ai-vault/scan-service/session-scanner-service-entry')
      return
    case 'computer-sidecar':
      await import('../../../../src/main/computer/computer-sidecar')
      break
    case 'backend-entry':
      if (typeof __ORCA_ORCAD_STANDALONE__ === 'boolean' && __ORCA_ORCAD_STANDALONE__) {
        throw new Error('Standalone orcad does not bundle desktop backend-entry.')
      } else {
        // Without the else, non-AOT builds keep the import.
        await import('../../../../src/main/backend/backend-entry')
      }
      break
    case 'utility-worker-host-entry':
      await import('../../../../src/main/utility-worker-host/utility-worker-host-entry')
      break
    case 'plugin-host-entry':
      await import('../../../../src/main/plugins/workers/plugin-host-entry')
      break
    case 'wsl-transcript-fs-process-entry':
      await import('../../../../src/main/native-chat/transcript-filesystem/process/wsl-transcript-fs-process-entry')
      break
    case 'run-script': {
      const scriptPath = remainingArgs[0]
      if (!scriptPath) {
        process.stderr.write('Missing script path for --orca-internal-child run-script\n')
        process.exit(1)
      }
      const resolvedPath = resolve(scriptPath)
      process.argv = [process.argv[0] ?? process.execPath, resolvedPath, ...remainingArgs.slice(1)]
      await import(pathToFileURL(resolvedPath).href)
      break
    }
    case 'stdio-bridge': {
      const { runOrcadInternalStdioBridge } = await import('./orcad-internal-remote-probes')
      runOrcadInternalStdioBridge(remainingArgs[0])
      break
    }
    case 'read-readiness-pid': {
      const { runOrcadInternalReadReadinessPid } = await import('./orcad-internal-remote-probes')
      runOrcadInternalReadReadinessPid(remainingArgs[0])
      break
    }
    case 'owner-admission': {
      const { runOrcadInternalOwnerAdmission } = await import('./orcad-internal-remote-probes')
      runOrcadInternalOwnerAdmission(remainingArgs[0])
      break
    }
    case 'adopted-directory-probe': {
      const { runAdoptedDirectoryProbe } =
        await import('../../../../src/main/native-chat/agent-session-journal/history-import/adopted-directory-probe')
      await runAdoptedDirectoryProbe()
      break
    }
    case 'cross-ns-socket-probe': {
      const { runOrcadInternalCrossNsSocketProbe } = await import('./orcad-internal-cross-ns-probe')
      runOrcadInternalCrossNsSocketProbe(remainingArgs[0], remainingArgs[1], remainingArgs[2])
      break
    }
  }
}
