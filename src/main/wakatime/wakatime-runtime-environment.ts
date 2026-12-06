import {
  DEFAULT_WAKATIME_API_URL,
  type WakaTimeApiKeySource,
  type WakaTimeCliState,
  type WakaTimeOAuthTokenSource
} from '../../shared/wakatime/wakatime-types'
import { resolveWakaTimeCredentials } from './wakatime-api-key-store'
import { buildWakaTimeBaseCliArgs } from './wakatime-cli-codec'
import { ensureWakaTimeCli } from './wakatime-cli-manager'
import { getWakaTimeConfigPath } from './wakatime-config-file'

export class WakaTimeRuntimeEnvironment {
  public readonly pluginUserAgent: string
  public cliState: WakaTimeCliState = 'unknown'
  public cliVersion: string | null = null
  public cliPath: string | null = null
  public apiKey: string | null = null
  public apiKeySource: WakaTimeApiKeySource = 'none'
  public oauthToken: string | null = null
  public oauthTokenSource: WakaTimeOAuthTokenSource = 'none'
  public apiUrl: string = DEFAULT_WAKATIME_API_URL
  public configPath: string = getWakaTimeConfigPath()
  public lastCliError: string | null = null
  private cliEnsurePromise: Promise<string | null> | null = null
  private refreshSeq = 0
  private readonly onChanged: () => void

  constructor(appVersion: string, onChanged: () => void) {
    this.pluginUserAgent = `orca/${appVersion} orca-wakatime/${appVersion}`
    this.onChanged = onChanged
  }

  public async refreshCredentials(settingsApiUrl: string): Promise<void> {
    const seq = ++this.refreshSeq
    const resolved = await resolveWakaTimeCredentials(settingsApiUrl)
    if (seq !== this.refreshSeq) {
      return
    }
    this.apiKey = resolved.apiKey
    this.apiKeySource = resolved.apiKeySource
    this.oauthToken = resolved.oauthToken
    this.oauthTokenSource = resolved.oauthTokenSource
    this.apiUrl = resolved.apiUrl
    this.configPath = resolved.configPath
    this.onChanged()
  }

  public async ensureCliReady(forceDownload = false): Promise<string | null> {
    if (!forceDownload && this.cliPath && this.cliState === 'ready') {
      return this.cliPath
    }
    if (this.cliEnsurePromise && !forceDownload) {
      return this.cliEnsurePromise
    }
    let run: Promise<string | null> | null = null
    run = (async (): Promise<string | null> => {
      try {
        const status = await ensureWakaTimeCli({
          forceDownload,
          onStateChange: (state) => {
            this.cliState = state
            this.onChanged()
          }
        })
        this.cliPath = status.cliPath
        this.cliVersion = status.cliVersion
        this.cliState = status.cliPath ? 'ready' : 'error'
        this.lastCliError = status.cliPath ? null : 'wakatime-cli binary not found'
        this.onChanged()
        return this.cliPath
      } catch (error) {
        this.cliState = 'error'
        this.lastCliError = error instanceof Error ? error.message : String(error)
        this.onChanged()
        return null
      } finally {
        if (this.cliEnsurePromise === run) {
          this.cliEnsurePromise = null
        }
      }
    })()
    this.cliEnsurePromise = run
    return run
  }

  public baseCliArgs(): string[] {
    return buildWakaTimeBaseCliArgs({
      pluginUserAgent: this.pluginUserAgent,
      apiKey: this.apiKey,
      apiKeySource: this.apiKeySource,
      apiUrl: this.apiUrl,
      configPath: this.configPath
    })
  }
}
