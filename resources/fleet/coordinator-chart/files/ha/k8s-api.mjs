// Minimal Kubernetes API client for the in-cluster service account: no dependencies, token re-read per call
// (projected tokens rotate).
import { readFile } from 'node:fs/promises'
import { request } from 'node:https'

// The pod mounts a projected short-lived token here (automountServiceAccountToken is off).
const SA_DIR = process.env.ORCA_HA_KUBE_API_DIR ?? '/run/kube-api'

export class KubeApiError extends Error {
  constructor(status, body) {
    super(`Kubernetes API answered ${status}: ${String(body).slice(0, 300)}`)
    this.status = status
  }
}

export function inClusterApi({ timeoutMs = 4000 } = {}) {
  const host = process.env.KUBERNETES_SERVICE_HOST
  const port = process.env.KUBERNETES_SERVICE_PORT ?? '443'
  if (!host) {
    throw new Error('KUBERNETES_SERVICE_HOST is not set; the supervisor runs only in a pod.')
  }
  let ca
  return async function call(method, path, body, contentType = 'application/json') {
    ca ??= await readFile(`${SA_DIR}/ca.crt`)
    const token = (await readFile(`${SA_DIR}/token`, 'utf8')).trim()
    const payload = body === undefined ? undefined : JSON.stringify(body)
    return await new Promise((resolve, reject) => {
      const req = request(
        {
          host,
          port,
          method,
          path,
          ca,
          timeout: timeoutMs,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(payload === undefined
              ? {}
              : { 'content-type': contentType, 'content-length': Buffer.byteLength(payload) })
          }
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(text ? JSON.parse(text) : undefined)
            } else {
              reject(new KubeApiError(res.statusCode, text))
            }
          })
        }
      )
      req.on('timeout', () => req.destroy(new Error(`Kubernetes API ${method} ${path} timed out`)))
      req.on('error', reject)
      if (payload !== undefined) {
        req.write(payload)
      }
      req.end()
    })
  }
}
