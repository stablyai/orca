import { parentPort, workerData } from 'node:worker_threads'
import type { HookIngressStart } from './hook-ingress-protocol'
import { serveHookIngress } from './hook-ingress-worker-server'

if (!parentPort) {
  throw new Error('Hook ingress requires a parent port')
}
serveHookIngress(parentPort, workerData as HookIngressStart)
