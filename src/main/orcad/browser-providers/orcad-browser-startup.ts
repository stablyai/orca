import { BrowserError } from '../../browser/browser-error'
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
import { resolveOrcadAgentBrowserBinary } from './orcad-agent-browser-binary'
import { orcadClientPageCommand } from './orcad-client-page-commands'
import { explainMissingEngineTab } from './orcad-hidden-engine-refusal'

const DRIVER_RECHECK_MS = 10_000

/** Discover browsers asynchronously so authorization UI cannot block core RPC readiness. */
export function startOrcadBrowserProvider(options: OrcadBrowserProviderOptions): {
  ready: Promise<void>
  stop(): Promise<void>
} {
  const controller = new AbortController()
  let provider: OrcadBrowserProvider | null = null
  let startupError: unknown
  let stopping: Promise<void> | undefined
  let driverMissing = false
  let recheckAfter = 0
  let recheck: Promise<void> | undefined
  const providerOptions = {
    ...options,
    signal: controller.signal,
    onMissingDriver: () => {
      driverMissing = true
    }
  }
  const reportError = (error: unknown): void => {
    startupError = error
    if (!controller.signal.aborted) {
      console.warn('[orcad] Browser startup failed:', error)
    }
  }
  const refreshDriver = (): Promise<void> | undefined => {
    if (!driverMissing || controller.signal.aborted || performance.now() < recheckAfter) {
      return recheck
    }
    recheck ??= Promise.resolve()
      .then(async () => {
        const path = await (options.resolveAgentBrowserBinary ?? resolveOrcadAgentBrowserBinary)()
        if (!path || controller.signal.aborted) {
          return
        }
        driverMissing = false
        provider = await resolveOrcadBrowserProvider({
          ...providerOptions,
          resolveAgentBrowserBinary: () => path
        })
      })
      .catch(reportError)
      .finally(() => {
        recheck = undefined
        recheckAfter = performance.now() + DRIVER_RECHECK_MS
      })
    return recheck
  }
  const engineAvailable = (): boolean => {
    void refreshDriver()
    return !controller.signal.aborted && !!provider?.isAvailable()
  }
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
            const pending = refreshDriver()
            const call = (): unknown => {
              if (controller.signal.aborted || !provider?.isAvailable()) {
                throw browserUnavailableError()
              }
              const engine = (commands ??= provider.factory(host))
              return explainMissingEngineTab(host, () => callBrowserCommand(engine, name, args))
            }
            return pending ? pending.then(call) : call()
          }
          return (
            orcadClientPageCommand(host, property, forward, engineAvailable) ??
            ((...args: unknown[]) => forward(args))
          )
        }
      })
    },
    {
      supportsEngineCapability: (capability) =>
        provider?.supportsEngineCapability?.(capability) === true,
      identity: () => provider?.identity?.() ?? null,
      headless: true,
      clientHostingWithoutEngine: true,
      // orcad lists its engine's profiles, but a desktop-hosted page can only take Default (orcadBrowserProfileId refuses the rest).
      limitsClientPagesToDefaultProfile: true,
      isAvailable: engineAvailable
    }
  )
  const ready = Promise.resolve()
    .then(() => resolveOrcadBrowserProvider(providerOptions))
    .then(
      // The factory still serves desktop-hosted pages when no engine provider resolves.
      (resolved) => {
        provider = resolved
      },
      reportError
    )
  return {
    ready,
    stop: () => {
      controller.abort()
      stopping ??= ready.then(async () => {
        await recheck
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
