import { BrowserError } from '../../browser/browser-error'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import {
  browserUnavailableError,
  setRuntimeBrowserCommandsFactory
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  OrcadBrowserCleanupError,
  resolveOrcadBrowserProvider,
  type OrcadBrowserProvider,
  type OrcadBrowserProviderOptions
} from './orcad-browser-provider'
import { orcadClientPageCommand } from './orcad-client-page-commands'
import { explainMissingEngineTab } from './orcad-hidden-engine-refusal'

const RESOLVE_RETRY_COOLDOWN_MS = 30_000

/** Discover browsers asynchronously so authorization UI cannot block core RPC readiness. */
export function startOrcadBrowserProvider(options: OrcadBrowserProviderOptions): {
  ready: Promise<void>
  stop(): Promise<void>
} {
  const controller = new AbortController()
  let provider: OrcadBrowserProvider | null = null
  let startupError: unknown
  let retainedCleanupError: unknown
  let stopping: Promise<void> | undefined
  let lastResolveAttemptAt = 0
  let resolving: Promise<void> | null = null
  const resolveProvider = (): Promise<void> => {
    lastResolveAttemptAt = Date.now()
    const attempt = Promise.resolve()
      .then(() => resolveOrcadBrowserProvider({ ...options, signal: controller.signal }))
      .then(
        // The factory still serves desktop-hosted pages when no engine provider resolves.
        (resolved) => {
          provider = resolved
          startupError = undefined
        },
        (error: unknown) => {
          startupError = error
          // A failed cleanup leaves process state unknown; successful retries must not erase it.
          if (error instanceof OrcadBrowserCleanupError) {
            retainedCleanupError = error.cleanupFailure
          }
          if (!controller.signal.aborted) {
            console.warn('[orcad] Browser startup failed:', error)
          }
        }
      )
    const settled = attempt.finally(() => {
      if (resolving === settled) {
        resolving = null
      }
    })
    resolving = settled
    return attempt
  }
  // Retry transient boot failures in the background past the cooldown so the browser is not bricked until restart.
  const reResolveAfterCooldown = (): void => {
    if (controller.signal.aborted || provider || resolving) {
      return
    }
    if (Date.now() - lastResolveAttemptAt < RESOLVE_RETRY_COOLDOWN_MS) {
      return
    }
    void resolveProvider().catch(() => undefined)
  }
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
              reResolveAfterCooldown()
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
      identity: () => provider?.identity?.() ?? null,
      headless: true,
      clientHostingWithoutEngine: true,
      // orcad lists its engine's profiles, but a desktop-hosted page can only take Default (orcadBrowserProfileId refuses the rest).
      limitsClientPagesToDefaultProfile: true,
      isAvailable: engineAvailable
    }
  )
  const ready = resolveProvider()
  return {
    ready,
    stop: () => {
      controller.abort()
      stopping ??= (resolving ?? Promise.resolve()).then(async () => {
        await provider?.stop()
        // Resolver errors may include failed cleanup of partially started providers.
        if (startupError) {
          throw startupError
        }
        if (retainedCleanupError) {
          throw retainedCleanupError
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
