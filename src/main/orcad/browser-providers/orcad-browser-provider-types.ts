import type { RuntimeMobileSessionBrowserTab } from '../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeBrowserCommandsFactory,
  RuntimeBrowserIdentity
} from '../../runtime/browser/installation/runtime-browser-commands-factory'

export type OrcadBrowserProvider = {
  kind: 'electron' | 'chromium'
  factory: RuntimeBrowserCommandsFactory
  isAvailable(): boolean
  /** Engine-served capabilities, such as the cookie clears, that an older browser engine lacks. */
  supportsEngineCapability?(capability: string): boolean
  /** Configured non-default profile on the engine for new tabs, or null for Default. */
  getEngineDefaultProfileId?(): Promise<string | null>
  /** Streamable engine pages in a workspace, published to clients' session tabs. */
  listEngineSessionTabs?(worktreeId: string): readonly RuntimeMobileSessionBrowserTab[]
  /** Single-probe reader for synchronous multi-workspace inventory passes. */
  createEngineSessionTabsReader?(): (
    worktreeId: string
  ) => readonly RuntimeMobileSessionBrowserTab[]
  /** Owning workspace of a live tab registered in this browser provider. */
  getWorktreeIdForTab?(browserPageId: string): string | undefined
  identity?(): RuntimeBrowserIdentity | null
  stop(): Promise<void>
}

export type OrcadBrowserProviderOptions = {
  userDataPath: string
  signal?: AbortSignal
  environment?: NodeJS.ProcessEnv
  resolveInstalledElectronExecutable?: () => Promise<string | null>
  resolveAgentBrowserBinary?: () => string | null | Promise<string | null>
}
