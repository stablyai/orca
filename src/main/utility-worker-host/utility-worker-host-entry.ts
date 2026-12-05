import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { sampleUtilityWorkerHeaps } from './utility-worker-heap-sampler'
import { createUtilityWorkerRelay, type UtilityWorkerRelayPort } from './utility-worker-relay'
import type {
  UtilityWorkerHostEvent,
  UtilityWorkerHostRequest
} from './utility-worker-host-protocol'

installFatalSignalListenerGuard()

type UtilityParentPort = {
  on(
    event: 'message',
    listener: (event: { data: UtilityWorkerHostRequest; ports: UtilityWorkerRelayPort[] }) => void
  ): unknown
  postMessage(message: UtilityWorkerHostEvent): void
}

// Electron types it as always set, but only a utility process has one.
const parent: UtilityParentPort | undefined = process.parentPort
if (!parent) {
  throw new Error('The worker host must run as an Electron utility process')
}

const control = parent
const relay = createUtilityWorkerRelay({ onWorkersChanged: () => heaps.workersChanged() })
const heaps = sampleUtilityWorkerHeaps(relay.workers, (report) =>
  control.postMessage({ type: 'heap', report })
)

parent.on('message', ({ data, ports: transferred }) => {
  if (data.type === 'budget') {
    relay.setBudget(data.bytes)
    return
  }
  if (data.type === 'ack') {
    if ('seqs' in data) {
      relay.ackBatch(data.seqs)
    } else {
      relay.ack(data.seq)
    }
    return
  }
  const port = transferred[0]
  if (port) {
    relay.host(data, port)
  }
})
parent.postMessage({ type: 'ready' })
