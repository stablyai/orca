import type {
  BridgeBrowserLocalParams,
  BridgeBrowserViewResult,
  BridgeBrowserViewFrame,
  BridgeBrowserViewShowParams
} from '../mobile-web-shell/bridge/native-capabilities/bridge-browser-verbs'

// What a served page can ask the app shell to draw for a browser tab; null when the installed app cannot.
export type ShellLocalBrowser = {
  openFullScreen: ((params: BridgeBrowserLocalParams) => Promise<void>) | null
  // A native web view the shell places over the page's pane.
  placed: {
    show: (params: BridgeBrowserViewShowParams) => Promise<BridgeBrowserViewResult>
    move: (id: string, frame: BridgeBrowserViewFrame) => Promise<void>
    remove: (id: string) => Promise<void>
    adopt: (id: string, url: string) => Promise<void>
  } | null
}
