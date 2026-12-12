import { setMainHttpClient } from './http-client'

/** Installs a main HTTP client that records each request URL and answers with `respond`. */
export function recordMainHttpClient(respond: () => Response): string[] {
  const seen: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url) => {
      seen.push(url)
      return respond()
    }
  })
  return seen
}
