import { request } from 'node:https'
import { readFile } from 'node:fs/promises'
import { isRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

const SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount'

/** A Kubernetes API answer that was not 2xx; `reason` is the Status reason (e.g. AlreadyExists). */
export class K8sApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string
  ) {
    super(message)
  }
}

export type K8sRequest = {
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH'
  path: string
  body?: unknown
  /** PATCH only; merge patch by default. */
  contentType?: string
}

export type K8sCall = (req: K8sRequest) => Promise<unknown>

export type K8sEndpoint = { host: string; port: number; token: string; ca: Buffer | null }

/** The pod's own API access: its ServiceAccount token and the cluster CA, re-read per call (rotated). */
export async function inClusterEndpoint(
  env: NodeJS.ProcessEnv = process.env
): Promise<K8sEndpoint> {
  const host = env.KUBERNETES_SERVICE_HOST
  if (!host) {
    throw new Error('Not running in a Kubernetes pod (KUBERNETES_SERVICE_HOST is unset)')
  }
  const [token, ca] = await Promise.all([
    readFile(`${SA_DIR}/token`, 'utf-8'),
    readFile(`${SA_DIR}/ca.crt`).catch(() => null)
  ])
  return { host, port: Number(env.KUBERNETES_SERVICE_PORT ?? 443), token: token.trim(), ca }
}

function errorOf(status: number, text: string): K8sApiError {
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) {
      const p = parsed
      return new K8sApiError(
        status,
        typeof p.reason === 'string' ? p.reason : '',
        typeof p.message === 'string' ? p.message : text.slice(0, 300)
      )
    }
  } catch {
    // Not a Status object.
  }
  return new K8sApiError(status, '', text.slice(0, 300) || `HTTP ${status}`)
}

/** JSON calls to the API server; `endpoint` is read per call so a rotated token is picked up. */
export function k8sCaller(endpoint: () => Promise<K8sEndpoint>, timeoutMs = 15_000): K8sCall {
  return async (req) => {
    const ep = await endpoint()
    const payload = req.body === undefined ? undefined : JSON.stringify(req.body)
    return new Promise((resolve, reject) => {
      const r = request(
        {
          host: ep.host,
          port: ep.port,
          method: req.method,
          path: req.path,
          ...(ep.ca ? { ca: ep.ca } : {}),
          timeout: timeoutMs,
          headers: {
            Authorization: `Bearer ${ep.token}`,
            Accept: 'application/json',
            ...(payload !== undefined
              ? {
                  'Content-Type':
                    req.method === 'PATCH'
                      ? (req.contentType ?? 'application/merge-patch+json')
                      : 'application/json',
                  'Content-Length': Buffer.byteLength(payload)
                }
              : {})
          }
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf-8')
            const status = res.statusCode ?? 0
            if (status < 200 || status >= 300) {
              reject(errorOf(status, text))
              return
            }
            try {
              resolve(text ? JSON.parse(text) : null)
            } catch (error) {
              reject(error)
            }
          })
        }
      )
      r.on('timeout', () => r.destroy(new Error(`Kubernetes API ${req.method} timed out`)))
      r.on('error', reject)
      if (payload !== undefined) {
        r.write(payload)
      }
      r.end()
    })
  }
}
