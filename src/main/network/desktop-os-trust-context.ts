import { createSecureContext, type SecureContext } from 'node:tls'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { getBundledCaWithoutPolicy } from './node-system-ca'

const SYSTEM_CA_WAIT_MS = 3_000

let context: Promise<SecureContext | undefined> | undefined

/** Reading the OS store blocks for 80-180 ms on macOS, so it runs off the main thread. */
function readSystemCa(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(
      `
        const { X509Certificate } = require('node:crypto')
        const { getCACertificates } = require('node:tls')
        const { parentPort } = require('node:worker_threads')
        // Cross-signed or expired copies of a root break chains its current copy verifies.
        const isCurrentRoot = (pem) => {
          try {
            const { subject, issuer, validTo } = new X509Certificate(pem)
            return subject === issuer && Date.parse(validTo) > Date.now()
          } catch {
            return false
          }
        }
        parentPort.postMessage(getCACertificates('system').filter(isCurrentRoot))
      `,
      { eval: true, name: 'orca-system-ca' }
    )
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) =>
      reject(new Error(`System certificate read exited without a result (${code})`))
    )
  })
}

async function createOsTrustContext(): Promise<SecureContext | undefined> {
  try {
    const bundled = getBundledCaWithoutPolicy()
    const system = bundled ? await readSystemCa() : []
    return bundled && system.length > 0
      ? createSecureContext({ ca: Array.from(new Set([...bundled, ...system])) })
      : undefined
  } catch (error) {
    console.warn('[network] Failed to load OS CA certificates', error)
    return undefined
  }
}

/**
 * Lets the desktop's Node sockets trust the certificates its Chromium requests already trust;
 * undefined keeps Node's default list. Parsed once, so later dials pay nothing.
 */
export async function getDesktopOsTrustContext(): Promise<SecureContext | undefined> {
  if (!process.versions.electron) {
    return undefined
  }
  context ??= createOsTrustContext()
  // A hung OS store must not hold every dial; it is used once it answers.
  return waitForPromiseWithSignal(context, AbortSignal.timeout(SYSTEM_CA_WAIT_MS)).catch(
    () => undefined
  )
}
