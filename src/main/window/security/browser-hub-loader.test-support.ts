// Stands in for browser-hub-loader: a hub of the real webview policy, loaded now unless a test holds it.
import { installBrowserWebviewHostPolicy } from './browser-webview-host-policy'

type TestHub = { installBrowserWebviewHostPolicy: typeof installBrowserWebviewHostPolicy }

let hub: TestHub | null = { installBrowserWebviewHostPolicy }
const pending = new Set<(loaded: TestHub) => void>()

export function getLoadedBrowserHub(): TestHub | null {
  return hub
}

export function whenBrowserHubLoaded(configure: (loaded: TestHub) => void): () => void {
  if (hub) {
    configure(hub)
    return () => {}
  }
  pending.add(configure)
  return () => {
    pending.delete(configure)
  }
}

export function holdBrowserHubForTest(): void {
  hub = null
}

export function loadBrowserHubForTest(loaded: TestHub = { installBrowserWebviewHostPolicy }): void {
  hub = loaded
  for (const configure of pending) {
    configure(loaded)
  }
  pending.clear()
}
