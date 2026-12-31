import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import type { RuntimeConstructionDependencies } from '../../construction/runtime-construction-dependencies'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { getCompatibleSelectedCodexHomePath } from '../../../pty/host-env/codex-home'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'

type SelectedCodexHomeForChatHost = {
  getAccounts(): Pick<RuntimeAccountController, 'prepareHostAgentLaunch' | 'hostLaunchEnvFor'>
  getCodexLaunchPreparer(): NonNullable<
    RuntimeConstructionDependencies['prepareCodexStructuredLaunch']
  > | null
  getCodexLaunchHomeReader(): NonNullable<
    RuntimeConstructionDependencies['resolveCodexStructuredLaunchHome']
  > | null
  requireStore(): Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'>
}

/** The Codex account a non-Codex chat's own `codex` runs use. */
export class SelectedCodexHomeForChat {
  // Single-flight and memoized per host Codex selection so concurrent/repeated non-Codex spawns prepare once.
  private preparedNonCodexChatCodexHome: {
    key: string
    generation: number
    home: string
  } | null = null
  private pendingNonCodexChatCodexHome: {
    key: string
    generation: number
    promise: Promise<{ matched: boolean; home: string | null }>
  } | null = null
  private codexSelectionGeneration = 0
  private codexSelectionGenerationWatched = false
  private lastObservedCodexSelectionKey: string | null = null

  constructor(private readonly host: SelectedCodexHomeForChatHost) {}

  /** Prepare the host's selected managed Codex account home for a non-Codex chat; null leaves CODEX_HOME untouched. */
  async prepare(): Promise<string | null> {
    const prepare = this.host.getCodexLaunchPreparer()
    if (prepare) {
      const readSelection = (): { key: string; homePath: string } | null => {
        const settings = this.host.requireStore().getSettings()
        const hostAccountId = normalizeCodexRuntimeSelection(settings).host
        if (hostAccountId === null) {
          return null
        }
        const homePath =
          settings.codexManagedAccounts
            ?.find((account) => account.id === hostAccountId)
            ?.managedHomePath?.trim() ?? ''
        return { key: `${hostAccountId}\0${homePath}`, homePath }
      }
      if (!this.codexSelectionGenerationWatched) {
        this.codexSelectionGenerationWatched = true
        this.lastObservedCodexSelectionKey = readSelection()?.key ?? null
        this.host.requireStore().onSettingsChanged?.((updates) => {
          if (
            'activeCodexManagedAccountId' in updates ||
            'activeCodexManagedAccountIdsByRuntime' in updates ||
            'codexManagedAccounts' in updates
          ) {
            const nextKey = readSelection()?.key ?? null
            if (nextKey !== this.lastObservedCodexSelectionKey) {
              this.lastObservedCodexSelectionKey = nextKey
              this.codexSelectionGeneration += 1
              this.preparedNonCodexChatCodexHome = null
            }
          }
        })
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const selection = readSelection()
        const generation = this.codexSelectionGeneration
        this.lastObservedCodexSelectionKey = selection?.key ?? null
        if (selection === null) {
          this.preparedNonCodexChatCodexHome = null
          return null
        }
        const { key } = selection
        if (
          this.preparedNonCodexChatCodexHome?.key === key &&
          this.preparedNonCodexChatCodexHome.generation === generation
        ) {
          return this.preparedNonCodexChatCodexHome.home
        }
        this.preparedNonCodexChatCodexHome = null
        if (
          this.pendingNonCodexChatCodexHome?.key === key &&
          this.pendingNonCodexChatCodexHome.generation === generation
        ) {
          const result = await this.pendingNonCodexChatCodexHome.promise
          if (
            result.matched &&
            this.codexSelectionGeneration === generation &&
            readSelection()?.key === key
          ) {
            return result.home
          }
          continue
        }
        const work = (async (): Promise<{ matched: boolean; home: string | null }> => {
          const home = await prepare({
            launchEnv: {},
            launchesCodex: false,
            pollWindowsSandboxMarker: false
          })
          const current = readSelection()
          if (this.codexSelectionGeneration !== generation || current?.key !== key) {
            return { matched: false, home: null }
          }
          const compatible = getCompatibleSelectedCodexHomePath(
            { runtime: 'host' },
            home?.trim() || null
          )
          if (!compatible) {
            return { matched: true, home: null }
          }
          // Reject a home that belongs to another account (e.g. an A -> B -> A switch mid-prep).
          let resolvedExpected: string | null = null
          const readLaunchHome = this.host.getCodexLaunchHomeReader()
          if (readLaunchHome) {
            try {
              resolvedExpected = (await readLaunchHome({ launchEnv: {} }))?.trim() || null
            } catch {
              resolvedExpected = null
            }
          }
          const expectedHome = resolvedExpected ?? (current.homePath || null)
          if (
            expectedHome &&
            normalizeRuntimePathForComparison(compatible) !==
              normalizeRuntimePathForComparison(expectedHome)
          ) {
            return { matched: false, home: null }
          }
          if (this.codexSelectionGeneration !== generation || readSelection()?.key !== key) {
            return { matched: false, home: null }
          }
          this.preparedNonCodexChatCodexHome = { key, generation, home: compatible }
          return { matched: true, home: compatible }
        })()
        const entry = { key, generation, promise: work }
        this.pendingNonCodexChatCodexHome = entry
        try {
          const result = await work
          if (
            result.matched &&
            this.codexSelectionGeneration === generation &&
            readSelection()?.key === key
          ) {
            return result.home
          }
        } finally {
          if (this.pendingNonCodexChatCodexHome === entry) {
            this.pendingNonCodexChatCodexHome = null
          }
        }
      }
      return null
    }
    // A WSL guest host has no local account services; its desktop pushes the distro's selected home.
    await this.host.getAccounts().prepareHostAgentLaunch(null)
    const pushed = this.host.getAccounts().hostLaunchEnvFor(null).CODEX_HOME?.trim()
    return pushed ? getCompatibleSelectedCodexHomePath({ runtime: 'host' }, pushed) : null
  }
}
