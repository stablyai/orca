import { getMainHttpClient, type MainHttpClient } from '../network/http-client'

let desktopClient: MainHttpClient | undefined

export function setRateLimitHttpClient(client: MainHttpClient | undefined): void {
  desktopClient = client
}

export function getRateLimitHttpClient(): MainHttpClient {
  return desktopClient ?? getMainHttpClient()
}
