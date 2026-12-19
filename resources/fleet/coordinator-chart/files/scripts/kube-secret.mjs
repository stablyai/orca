// Minimal Kubernetes Secret client for the coordinator's init containers. It reads the projected
// ServiceAccount token (mounted into the init containers only) and talks to the API server over
// the in-cluster CA. It never prints Secret values.
import { readFileSync } from 'node:fs'
import { request } from 'node:https'

const TOKEN_DIR = process.env.KUBE_TOKEN_DIR ?? '/run/kube-api'
const NAMESPACE = process.env.POD_NAMESPACE ?? ''

function call(method, path, body) {
  const token = readFileSync(`${TOKEN_DIR}/token`, 'utf8').trim()
  const ca = readFileSync(`${TOKEN_DIR}/ca.crt`)
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: process.env.KUBERNETES_SERVICE_HOST,
        port: process.env.KUBERNETES_SERVICE_PORT ?? 443,
        method,
        path,
        ca,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {})
        },
        timeout: 15_000
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = null
          try {
            json = text ? JSON.parse(text) : null
          } catch {
            // A proxy or an API server error page: keep the status, drop the body.
          }
          resolve({ status: res.statusCode ?? 0, json })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error(`${method} ${path} timed out`)))
    req.on('error', reject)
    if (payload) { req.write(payload) }
    req.end()
  })
}

function secretPath(name) {
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name) || !NAMESPACE) {
    throw new Error(`bad Secret name or namespace: ${name}`)
  }
  return `/api/v1/namespaces/${NAMESPACE}/secrets/${name}`
}

/** The Secret's data as Buffers, and its resourceVersion for an optimistic update. */
export async function readSecret(name) {
  const res = await call('GET', secretPath(name))
  if (res.status !== 200) {
    throw new Error(`reading Secret ${name}: HTTP ${res.status} ${res.json?.reason ?? ''}`)
  }
  const data = Object.fromEntries(
    Object.entries(res.json.data ?? {}).map(([key, value]) => [key, Buffer.from(value, 'base64')])
  )
  return { data, resourceVersion: res.json.metadata.resourceVersion, secret: res.json }
}

/**
 * Replaces the Secret's data with `data`, only if nobody changed it since `read` (HTTP 409 then).
 * Keys not in `data` are dropped, so callers pass the full set.
 */
export async function writeSecret(name, read, data) {
  const body = {
    ...read.secret,
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v).toString('base64')]))
  }
  const res = await call('PUT', secretPath(name), body)
  if (res.status !== 200) {
    throw new Error(`writing Secret ${name}: HTTP ${res.status} ${res.json?.reason ?? ''}`)
  }
}

/** A namespaced object by API path suffix (e.g. `coordination.k8s.io/v1/leases/x`); null when it doesn't exist. */
export async function readObject(apiGroupPath, kindAndName) {
  if (!NAMESPACE || !/^[a-z0-9./-]+$/.test(apiGroupPath) || !/^[a-z]+\/[a-z0-9-]+$/.test(kindAndName)) {
    throw new Error(`bad object path: ${apiGroupPath} ${kindAndName}`)
  }
  const res = await call('GET', `/${apiGroupPath}/namespaces/${NAMESPACE}/${kindAndName}`)
  if (res.status === 404) { return null }
  if (res.status !== 200) {
    throw new Error(`reading ${kindAndName}: HTTP ${res.status} ${res.json?.reason ?? ''}`)
  }
  return res.json
}

/** Which of `keys` are present: all, none, or some (an operator error to stop on). */
export function presence(data, keys) {
  const present = keys.filter((key) => data[key]?.length > 0)
  return present.length === keys.length ? 'all' : present.length === 0 ? 'none' : 'some'
}
