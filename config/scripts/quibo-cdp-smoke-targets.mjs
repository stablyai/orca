import { waitUntilReady } from './quibo-cdp-smoke-ready.mjs'

export async function listTargets(port, fetchImpl = fetch) {
  let response
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/json/list`)
  } catch (error) {
    throw new Error(
      `could not reach CDP on port ${port} (${error.message}); start Quibo with --remote-debugging-port=${port}`
    )
  }
  if (!response.ok) {
    throw new Error(`CDP /json/list on port ${port} returned HTTP ${response.status}`)
  }
  return response.json()
}

export function pickPageTarget(targets, port) {
  const page = targets.find(
    (target) =>
      target.type === 'page' &&
      typeof target.webSocketDebuggerUrl === 'string' &&
      !String(target.url ?? '').startsWith('devtools://')
  )
  if (!page) {
    throw new Error(`no app page target on CDP port ${port}; is Quibo running?`)
  }
  return page
}

// The CDP port answers before the first window exists, so a cold start has no page target yet.
export async function waitForPageTarget(port, timeoutMs, fetchImpl = fetch) {
  let target
  let lastError
  const pending = await waitUntilReady(async () => {
    try {
      target = pickPageTarget(await listTargets(port, fetchImpl), port)
      return null
    } catch (error) {
      lastError = error
      return error.message
    }
  }, timeoutMs)
  if (pending) {
    throw lastError ?? new Error(`CDP on port ${port} ${pending}`)
  }
  return target
}
