import { createAgentHookIngestHostRuntime } from './agent-hook-ingest-host-runtime'
import type { IngestHostPort } from './agent-hook-ingest-protocol'

type UtilityParentPort = {
  once(event: 'message', listener: (event: { ports: IngestHostPort[] }) => void): unknown
}

// Electron types it as always set, but only a utility process has one.
const parentPort: UtilityParentPort | undefined = process.parentPort

if (parentPort) {
  parentPort.once('message', (event) => {
    const port = event.ports[0]
    if (!port) {
      process.exit(1)
    }
    const runtime = createAgentHookIngestHostRuntime(port)
    process.once('SIGTERM', () => runtime.dispose())
    process.once('SIGINT', () => runtime.dispose())
  })
}
