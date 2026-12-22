import { BrowserError } from '../../browser/browser-error'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import {
  browserUnavailableError,
  setRuntimeBrowserCommandsFactory
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  resolveOrcadBrowserProvider,
  type OrcadBrowserProvider,
  type OrcadBrowserProviderOptions
} from './orcad-browser-provider'
import { orcadClientPageCommand } from './orcad-client-page-commands'
import { explainMissingEngineTab } from './orcad-hidden-engine-refusal'

/** Discover browsers asynchronously so authorization UI cannot block core RPC readiness. */
export function startOrcadBrowserProvider(options: OrcadBrowserProviderOptions): {
  ready: Promise<void>
  stop(): Promise<void>
} {
  const controller = new AbortController()
  let provider: OrcadBrowserProvider | null = null
  let startupError: unknown
  let stopping: Promise<void> | undefined
  const engineAvailable = (): boolean => !controller.signal.aborted && !!provider?.isAvailable()
  const engineCanStream = (): boolean =>
    engineAvailable() &&
    provider?.supportsEngineCapability?.(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY) ===
      true
  setRuntimeBrowserCommandsFactory(
    (host) => {
      let commands: RuntimeBrowserCommands | undefined
      const target: RuntimeBrowserCommands = Object.create(null)
      return new Proxy(target, {
        get: (_target, property) => {
          if (property === 'then' || typeof property !== 'string') {
            return undefined
          }
          const forward = (args: unknown[], name: string = property): unknown => {
            if (!engineAvailable() || !provider) {
              throw browserUnavailableError()
            }
            const engine = (commands ??= provider.factory(host))
            return explainMissingEngineTab(host, () => callBrowserCommand(engine, name, args))
          }
          const getDefaultProfile = () =>
            engineAvailable() && provider?.getEngineDefaultProfileId
              ? provider.getEngineDefaultProfileId()
              : Promise.resolve(null)
          return (
            orcadClientPageCommand(
              host,
              property,
              forward,
              engineAvailable,
              engineCanStream,
              getDefaultProfile
            ) ?? ((...args: unknown[]) => forward(args))
          )
        }
      })
    },
    {
      supportsEngineCapability: (capability) =>
        provider?.supportsEngineCapability?.(capability) === true,
      listEngineSessionTabs: (worktreeId) =>
        !controller.signal.aborted && provider?.listEngineSessionTabs
          ? provider.listEngineSessionTabs(worktreeId)
          : [],
      createEngineSessionTabsReader: () => {
        const activeProvider = provider
        if (controller.signal.aborted || !activeProvider) {
          return () => []
        }
        if (activeProvider.createEngineSessionTabsReader) {
          return activeProvider.createEngineSessionTabsReader()
        }
        return activeProvider.listEngineSessionTabs && activeProvider.isAvailable()
          ? (worktreeId) => activeProvider.listEngineSessionTabs!(worktreeId)
          : () => []
      },
      getWorktreeIdForTab: (browserPageId) =>
        !controller.signal.aborted && provider?.isAvailable()
          ? provider.getWorktreeIdForTab?.(browserPageId)
          : undefined,
      identity: () => provider?.identity?.() ?? null,
      headless: true,
      clientHostingWithoutEngine: true,
      // orcad lists its engine's profiles, but a desktop-hosted page can only take Default (orcadBrowserProfileId refuses the rest).
      limitsClientPagesToDefaultProfile: true,
      isAvailable: engineAvailable
    }
  )
  const ready = Promise.resolve()
    .then(() => resolveOrcadBrowserProvider({ ...options, signal: controller.signal }))
    .then(
      // The factory still serves desktop-hosted pages when no engine provider resolves.
      (resolved) => {
        provider = resolved
      },
      (error: unknown) => {
        startupError = error
        if (!controller.signal.aborted) {
          console.warn('[orcad] Browser startup failed:', error)
        }
      }
    )
  return {
    ready,
    stop: () => {
      controller.abort()
      stopping ??= ready.then(async () => {
        await provider?.stop()
        // Resolver errors may include failed cleanup of partially started providers.
        if (startupError) {
          throw startupError
        }
      })
      return stopping
    }
  }
}

type BrowserCommandMember = (this: RuntimeBrowserCommands, ...args: unknown[]) => unknown

function isBrowserCommandMember(value: unknown): value is BrowserCommandMember {
  return typeof value === 'function'
}

function callBrowserCommand(
  commands: RuntimeBrowserCommands,
  name: string,
  args: unknown[]
): unknown {
  const member: unknown = name in commands ? commands[name] : undefined
  if (!isBrowserCommandMember(member)) {
    throw new BrowserError(BROWSER_UNAVAILABLE_ERROR_CODE, `Unknown browser command: ${name}`)
  }
  return member.call(commands, ...args)
}
