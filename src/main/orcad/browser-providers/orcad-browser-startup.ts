import { BrowserError } from '../../browser/browser-error'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import {
  browserUnavailableError,
  runtimeBrowserUnavailableCause,
  setRuntimeBrowserCommandsFactory
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  resolveOrcadBrowserProvider,
  type OrcadBrowserProvider,
  type OrcadBrowserProviderOptions
} from './orcad-browser-provider'
import { orcadAgentBrowserBinaryPresent } from './orcad-agent-browser-binary'
import { orcadClientPageCommand } from './orcad-client-page-commands'
import { explainMissingEngineTab } from './orcad-hidden-engine-refusal'

/** A provider declined for a missing driver looks again this often, once the driver may be there. */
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
  const resolve = () => resolveOrcadBrowserProvider({ ...options, signal: controller.signal })
  // No driver at startup: one installed later (a desktop topping up this slot) is picked up
  // without restarting the server, by one look (and resolve) at a time.
  let driverMissing = false
  let recheckedAt = 0
  let retry: Promise<void> | null = null
  const recheckDriver = (): void => {
    if (!driverMissing || provider || retry || controller.signal.aborted) {
      return
    }
    const now = Date.now()
    if (now - recheckedAt < DRIVER_RECHECK_MS) {
      return
    }
    recheckedAt = now
    retry = orcadAgentBrowserBinaryPresent()
      .then(async (present) => {
        if (!present || controller.signal.aborted) {
          return
        }
        driverMissing = false
        const resolved = await resolve()
        if (controller.signal.aborted) {
          await resolved?.stop()
        } else {
          provider = resolved
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.warn('[orcad] Browser startup failed:', error)
        }
      })
      .finally(() => {
        retry = null
      })
  }
  const engineAvailable = (): boolean => {
    recheckDriver()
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
            if (!engineAvailable() || !provider) {
              throw browserUnavailableError()
            }
            const engine = (commands ??= provider.factory(host))
            return explainMissingEngineTab(host, () => callBrowserCommand(engine, name, args))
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
      supportsScreencast: () => provider?.supportsScreencast?.() === true,
      headless: true,
      clientHostingWithoutEngine: true,
      isAvailable: engineAvailable
    }
  )
  const ready = Promise.resolve()
    .then(resolve)
    .then(
      // The factory still serves desktop-hosted pages when no engine provider resolves.
      (resolved) => {
        provider = resolved
        driverMissing =
          resolved === null &&
          !controller.signal.aborted &&
          runtimeBrowserUnavailableCause().reason === 'driver_missing'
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
        await retry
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
