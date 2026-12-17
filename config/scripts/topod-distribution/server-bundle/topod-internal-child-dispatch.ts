import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import type { TopoInternalChildName } from '../../../../src/shared/runtime/topod-internal-child'

export async function dispatchTopodInternalMainChild(
  childName: Exclude<TopoInternalChildName, 'cli'>,
  remainingArgs: readonly string[]
): Promise<void> {
  // Normalize argv so each child entry sees the standard `[execPath, entryName, ...args]` layout.
  process.argv = [process.argv[0] ?? 'topod', childName, ...remainingArgs]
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
      await import('../../../../src/main/backend/backend-entry')
      break
    case 'utility-worker-host-entry':
      await import('../../../../src/main/utility-worker-host/utility-worker-host-entry')
      break
    case 'plugin-host-entry':
      await import('../../../../src/main/plugins/workers/plugin-host-entry')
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
      const { runTopodInternalStdioBridge } = await import('./topod-internal-remote-probes')
      runTopodInternalStdioBridge(remainingArgs[0])
      break
    }
    case 'read-readiness-pid': {
      const { runTopodInternalReadReadinessPid } = await import('./topod-internal-remote-probes')
      runTopodInternalReadReadinessPid(remainingArgs[0])
      break
    }
    case 'owner-admission': {
      const { runTopodInternalOwnerAdmission } = await import('./topod-internal-remote-probes')
      runTopodInternalOwnerAdmission(remainingArgs[0])
      break
    }
    case 'cross-ns-socket-probe': {
      const { runTopodInternalCrossNsSocketProbe } = await import('./topod-internal-cross-ns-probe')
      runTopodInternalCrossNsSocketProbe(remainingArgs[0], remainingArgs[1], remainingArgs[2])
      break
    }
  }
}
