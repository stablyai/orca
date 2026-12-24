import { runCodexConfigSyncWslPass } from './codex-config-sync-wsl-pass'
import { errorMessage } from '../../../../shared/errors/error-message'

// Runs inside a WSL distro on Orca's pinned Node; prints one JSON line last.
try {
  const output = runCodexConfigSyncWslPass(process.argv.slice(2))
  process.stdout.write(`${JSON.stringify(output)}\n`)
} catch (error: unknown) {
  console.error(errorMessage(error))
  process.exitCode = 1
}
