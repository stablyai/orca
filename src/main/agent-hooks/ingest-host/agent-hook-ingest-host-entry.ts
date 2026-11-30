import { createAgentHookIngestHostRuntime } from './agent-hook-ingest-host-runtime'
import type { IngestHostPort } from './agent-hook-ingest-protocol'

type ParentPort = {
  once: (event: 'message', listener: (event: { ports: IngestHostPort[] }) => void) => void
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort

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
