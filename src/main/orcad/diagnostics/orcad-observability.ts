import process from 'node:process'
import { join } from 'node:path'
import { openRelayHistory } from '../../observability/relay-history'
import {
  closeObservabilityOnExit,
  initObservability,
  shutdownObservability
} from '../../observability/index'
import { getLogsDirectory, getOrcadTraceFilePath } from '../../observability/logs-directory'

/** Install before runtime startup; close after quit handlers so their spans reach disk. */
export function installOrcadObservability(desktopProfile = false): () => Promise<void> {
  const consent = initObservability({ traceFilePath: getOrcadTraceFilePath() })
  if (desktopProfile && consent.localFileEnabled) {
    void openRelayHistory(join(getLogsDirectory(), 'relay-history.json'))
  }
  // Exits that skip normal cleanup still get the queued tail.
  process.once('exit', closeObservabilityOnExit)
  return () => {
    // An exit during the bounded shutdown flush still writes the queued tail.
    return shutdownObservability().finally(() => process.off('exit', closeObservabilityOnExit))
  }
}
