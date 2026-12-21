// Tells a chat when the agent's API answers again after a lost connection.
import { useEffect, useState, useSyncExternalStore } from 'react'

// Any answer, even an error page, proves DNS and the route to the agent's API work again.
const PROBE_URLS: Partial<Record<string, string>> = {
  claude: 'https://api.anthropic.com/',
  codex: 'https://api.openai.com/',
  gemini: 'https://generativelanguage.googleapis.com/'
}
const FALLBACK_PROBE_URL = PROBE_URLS.claude as string
const FIRST_DELAY_MS = 2_000
const MAX_DELAY_MS = 60_000
const PROBE_TIMEOUT_MS = 10_000

function subscribeToNetworkChanges(onChange: () => void): () => void {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

async function apiAnswers(url: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    await fetch(url, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal
    })
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** While `enabled`, checks with backoff until the API answers; true from then on. The `online`
 *  event alone is not enough: it can fire before DNS works. */
export function useAgentApiReachable(agent: string, enabled: boolean): boolean {
  const url = PROBE_URLS[agent] ?? FALLBACK_PROBE_URL
  const online = useSyncExternalStore(subscribeToNetworkChanges, () => navigator.onLine)
  const [reachable, setReachable] = useState(false)
  if (!enabled && reachable) {
    setReachable(false)
  }
  useEffect(() => {
    if (!enabled || !online) {
      return
    }
    let stopped = false
    let delay = FIRST_DELAY_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async (): Promise<void> => {
      if (stopped) {
        return
      }
      if (await apiAnswers(url)) {
        if (!stopped) {
          setReachable(true)
        }
        return
      }
      delay = Math.min(delay * 2, MAX_DELAY_MS)
      if (!stopped) {
        timer = setTimeout(() => void check(), delay)
      }
    }
    timer = setTimeout(() => void check(), FIRST_DELAY_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [enabled, online, url])
  return enabled && online && reachable
}
