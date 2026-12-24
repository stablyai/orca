import { BrowserError } from '../../browser/browser-error'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import { opensOnPairedDesktop } from '../../runtime/browser/client-pages/server-agent-tab-placement'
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

const RETRY_MIN_DELAY_MS = 30_000
const RETRY_MAX_DELAY_MS = 5 * 60_000
const COMMAND_WAIT_TIMEOUT_MS = 10_000

const SKIP_ENGINE_RECOVERY_COMMANDS = new Set(['browserCloseServerPagesOfMissingProfiles'])

/** Discover browsers asynchronously so authorization UI cannot block core RPC readiness. */
export function startOrcadBrowserProvider(options: OrcadBrowserProviderOptions): {
  ready: Promise<void>
  stop(): Promise<void>
} {
  const controller = new AbortController()
  let provider: OrcadBrowserProvider | null = null
  let startupError: unknown
  let retryDisabled = false
  let stopping: Promise<void> | undefined
  let inFlight: Promise<void> | null = null
  let activeResolution: Promise<void> = Promise.resolve()
  let nextRetryAt = 0
  let retryDelayMs = RETRY_MIN_DELAY_MS
  const resolutionWaiters = new Set<() => void>()

  const notifyWaiters = (): void => {
    for (const notify of resolutionWaiters) {
      notify()
    }
  }

  const startResolution = (): Promise<void> => {
    const run = Promise.resolve()
      .then(() => resolveOrcadBrowserProvider({ ...options, signal: controller.signal }))
      .then(
        // The factory still serves desktop-hosted pages when no engine provider resolves.
        (resolved) => {
          provider = resolved
          startupError = undefined
          if (resolved) {
            retryDelayMs = RETRY_MIN_DELAY_MS
            nextRetryAt = 0
          } else if (!controller.signal.aborted) {
            nextRetryAt = performance.now() + retryDelayMs
            retryDelayMs = Math.min(retryDelayMs * 2, RETRY_MAX_DELAY_MS)
          }
        },
        (error: unknown) => {
          startupError = error
          if (error instanceof OrcadBrowserCleanupError) {
            // A partly started child may still hold the profile; do not spawn another on top of it.
            retryDisabled = true
          } else if (!controller.signal.aborted) {
            nextRetryAt = performance.now() + retryDelayMs
            retryDelayMs = Math.min(retryDelayMs * 2, RETRY_MAX_DELAY_MS)
          }
          if (!controller.signal.aborted) {
            console.warn('[orcad] Browser startup failed:', error)
          }
        }
      )
      .finally(() => {
        if (inFlight === run) {
          inFlight = null
        }
        notifyWaiters()
      })
    inFlight = run
    activeResolution = run
    return run
  }

  const ensureEngineReady = async (callerSignal?: AbortSignal): Promise<void> => {
    if (controller.signal.aborted || provider || retryDisabled || callerSignal?.aborted) {
      return
    }
    if (!inFlight) {
      if (performance.now() < nextRetryAt) {
        return
      }
      startResolution()
    }
    await waitForResolution(
      resolutionWaiters,
      () => inFlight === null || controller.signal.aborted,
      COMMAND_WAIT_TIMEOUT_MS,
      callerSignal
    )
  }

  const engineAvailable = (): boolean => !controller.signal.aborted && !!provider?.isAvailable()
  const engineCanStream = (): boolean =>
    engineAvailable() &&
    provider?.supportsEngineCapability?.(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY) ===
      true
  setRuntimeBrowserCommandsFactory(
    (host) => {
      host.getRuntimeBrowserPageRegistry().setLocalPopupConflictDetector?.({
        hasLocalEngine: engineAvailable,
        hasLocalPopupId: () => false
      })
      let commands: RuntimeBrowserCommands | undefined
      const target: RuntimeBrowserCommands = Object.create(null)
      return new Proxy(target, {
        get: (_target, property) => {
          if (property === 'then' || typeof property !== 'string') {
            return undefined
          }
          const invokeEngine = (args: unknown[], name: string = property): unknown => {
            if (!engineAvailable() || !provider) {
              throw browserUnavailableError()
            }
            const engine = (commands ??= provider.factory(host))
            return explainMissingEngineTab(host, () => callBrowserCommand(engine, name, args))
          }
          const forward = (args: unknown[], name: string = property): unknown => {
            if (
              !provider &&
              !controller.signal.aborted &&
              !retryDisabled &&
              !SKIP_ENGINE_RECOVERY_COMMANDS.has(name)
            ) {
              const callerSignal = extractCallerSignal(args)
              return ensureEngineReady(callerSignal).then(() => {
                callerSignal?.throwIfAborted()
                return invokeEngine(args, name)
              })
            }
            return invokeEngine(args, name)
          }
          const getDefaultProfile = () =>
            engineAvailable() && provider?.getEngineDefaultProfileId
              ? provider.getEngineDefaultProfileId()
              : Promise.resolve(null)
          const isTabCreate = property === 'browserTabCreate'
          if (isTabCreate) {
            const createTab = orcadClientPageCommand(
              host,
              'browserTabCreate',
              invokeEngine,
              engineAvailable,
              engineCanStream,
              getDefaultProfile
            )
            if (createTab) {
              return (...args: Parameters<RuntimeBrowserCommands['browserTabCreate']>) => {
                if (provider || controller.signal.aborted || retryDisabled) {
                  return createTab(...args)
                }
                // Wait before createOrcadClientTab only when the request would reach the local engine, never for paired-desktop placement.
                if (
                  args[0]?.placement?.kind !== 'client' &&
                  !opensOnPairedDesktop(host, args[0], args[1], false)
                ) {
                  const callerSignal = args[1]?.signal
                  return ensureEngineReady(callerSignal).then(() => {
                    callerSignal?.throwIfAborted()
                    return createTab(...args)
                  })
                }
                return createTab(...args)
              }
            }
          }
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
  const ready = startResolution()
  return {
    ready,
    stop: () => {
      controller.abort()
      notifyWaiters()
      stopping ??= activeResolution.then(async () => {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function extractCallerSignal(args: unknown[]): AbortSignal | undefined {
  for (const candidate of [args[1], args[2]]) {
    if (candidate instanceof AbortSignal) {
      return candidate
    }
    if (isRecord(candidate) && candidate.signal instanceof AbortSignal) {
      return candidate.signal
    }
  }
  return undefined
}

function waitForResolution(
  waiters: Set<() => void>,
  isSettled: () => boolean,
  timeoutMs: number,
  callerSignal?: AbortSignal
): Promise<void> {
  if (isSettled() || callerSignal?.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      waiters.delete(finish)
      callerSignal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()
    waiters.add(finish)
    callerSignal?.addEventListener('abort', finish, { once: true })
  })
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
