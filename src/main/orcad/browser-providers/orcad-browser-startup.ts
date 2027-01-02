import { BrowserError } from '../../browser/browser-error'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  parseOrcadBrowserIdleTimeoutMs,
  resolveOrcadBrowserSidecarMode,
  type OrcadBrowserSidecarMode
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import { opensOnPairedDesktop } from '../../runtime/browser/client-pages/server-agent-tab-placement'
import {
  browserUnavailableError,
  setRuntimeBrowserCommandsFactory,
  setRuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  probeOrcadBrowserProvider,
  resolveOrcadBrowserProvider,
  type OrcadBrowserProvider,
  type OrcadBrowserProviderOptions
} from './orcad-browser-provider'
import { ELECTRON_SIDECAR_START_TIMEOUT_MS } from './electron/electron-sidecar-launch'
import { OrcadBrowserSidecarController } from './orcad-browser-sidecar-controller'
import { orcadClientPageCommand } from './orcad-client-page-commands'
import { explainMissingEngineTab } from './orcad-hidden-engine-refusal'
import { isPlainRecord } from '#shared/validation/plain-record'

const RETRY_MIN_DELAY_MS = 30_000
const RETRY_MAX_DELAY_MS = 5 * 60_000
const COMMAND_WAIT_TIMEOUT_MS = 10_000

const SKIP_ENGINE_RECOVERY_COMMANDS = new Set(['browserCloseServerPagesOfMissingProfiles'])
const DORMANT_READ_OR_CLOSE_COMMANDS = new Set([
  'browserTabList',
  'browserTabCurrent',
  'browserTabShow',
  'browserTabSwitch',
  'browserTabClose',
  'browserTabAnnotations',
  'browserCloseServerPagesOfMissingProfiles'
])

type OrcadBrowserStartupOptions = OrcadBrowserProviderOptions & {
  mode?: OrcadBrowserSidecarMode
  idleTimeoutMs?: number | null
  retryMinDelayMs?: number
}

/**
 * Configure orcad's browser sidecar lifecycle (on-demand by default, eager, or off).
 * On-demand probes executable availability without launching Electron/Xvfb until first use.
 */
export function startOrcadBrowserProvider(options: OrcadBrowserStartupOptions): {
  ready: Promise<void>
  stop(): Promise<void>
} {
  const environment = options.environment ?? process.env
  const mode = resolveOrcadBrowserSidecarMode({ flagMode: options.mode, env: environment })
  const idleTimeout =
    options.idleTimeoutMs !== undefined
      ? { idleTimeoutMs: options.idleTimeoutMs, warning: null }
      : parseOrcadBrowserIdleTimeoutMs(environment)
  if (idleTimeout.warning) {
    console.warn(`[orcad] ${idleTimeout.warning}`)
  }

  const controller = new OrcadBrowserSidecarController({
    mode,
    idleTimeoutMs: mode === 'on-demand' ? idleTimeout.idleTimeoutMs : null,
    retryMinDelayMs: options.retryMinDelayMs ?? RETRY_MIN_DELAY_MS,
    retryMaxDelayMs: RETRY_MAX_DELAY_MS,
    commandWaitTimeoutMs: COMMAND_WAIT_TIMEOUT_MS,
    startWaitTimeoutMs:
      mode === 'on-demand' ? ELECTRON_SIDECAR_START_TIMEOUT_MS : COMMAND_WAIT_TIMEOUT_MS,
    probeProvider: (signal) => probeOrcadBrowserProvider({ ...options, signal }),
    startProvider: (signal) => resolveOrcadBrowserProvider({ ...options, signal }),
    onUnavailableCause: setRuntimeBrowserUnavailableCause
  })

  setRuntimeBrowserCommandsFactory((host) => createOrcadBrowserCommandProxy(host, controller), {
    supportsEngineCapability: (capability) => controller.supportsEngineCapability(capability),
    listEngineSessionTabs: (worktreeId) =>
      controller.getProvider()?.listEngineSessionTabs?.(worktreeId) ?? [],
    createEngineSessionTabsReader: () => {
      const activeProvider = controller.getProvider()
      if (!activeProvider) {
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
      controller.getProvider()?.getWorktreeIdForTab?.(browserPageId),
    identity: () => controller.getIdentity(),
    headless: true,
    clientHostingWithoutEngine: true,
    // orcad lists its engine's profiles, but a desktop-hosted page can only take Default (orcadBrowserProfileId refuses the rest).
    limitsClientPagesToDefaultProfile: true,
    isAvailable: () => controller.isAvailable()
  })

  const ready = controller.startInitial()
  return {
    ready,
    stop: () => controller.dispose()
  }
}

function createOrcadBrowserCommandProxy(
  host: RuntimeBrowserCommandHost,
  controller: OrcadBrowserSidecarController
): RuntimeBrowserCommands {
  let cachedCommands:
    | { provider: OrcadBrowserProvider; commands: RuntimeBrowserCommands }
    | undefined
  const getEngineCommands = (activeProvider: OrcadBrowserProvider): RuntimeBrowserCommands => {
    if (cachedCommands?.provider !== activeProvider) {
      cachedCommands = { provider: activeProvider, commands: activeProvider.factory(host) }
    }
    return cachedCommands.commands
  }
  const engineRunning = (): boolean => controller.isRunning()
  const engineDormant = (): boolean => controller.isDormant()
  const engineAvailable = (): boolean => controller.isAvailable()
  const engineCanStream = (): boolean =>
    controller.supportsEngineCapability(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY)

  const target: RuntimeBrowserCommands = Object.create(null)
  return new Proxy(target, {
    get: (_target, property) => {
      if (property === 'then' || typeof property !== 'string') {
        return undefined
      }
      const invokeEngine = (args: unknown[], name: string = property): unknown => {
        const activeProvider = controller.getProvider()
        if (!activeProvider) {
          throw browserUnavailableError()
        }
        const engine = getEngineCommands(activeProvider)
        return observeDefaultProfileCommand(controller, name, () =>
          controller.runWithActivity(activeProvider, () =>
            explainMissingEngineTab(host, () => callBrowserCommand(engine, name, args))
          )
        )
      }
      const forward = (args: unknown[], name: string = property): unknown => {
        if (SKIP_ENGINE_RECOVERY_COMMANDS.has(name) && !engineRunning()) {
          return engineDormant() ? Promise.resolve() : invokeEngine(args, name)
        }
        if (
          !engineRunning() &&
          !controller.isOff() &&
          !controller.isDisposed() &&
          !controller.isRetryDisabled()
        ) {
          const callerSignal = extractCallerSignal(args)
          return controller.ensureStarted(callerSignal).then(() => {
            callerSignal?.throwIfAborted()
            return invokeEngine(args, name)
          })
        }
        return invokeEngine(args, name)
      }
      const getDefaultProfile = () => controller.getEngineDefaultProfileId()
      if (property === 'browserTabCreate') {
        const createTab = orcadClientPageCommand(
          host,
          'browserTabCreate',
          forward,
          engineAvailable,
          engineCanStream,
          getDefaultProfile,
          engineDormant
        )
        if (createTab) {
          return (...args: Parameters<RuntimeBrowserCommands['browserTabCreate']>) => {
            if (
              engineRunning() ||
              controller.isOff() ||
              controller.isDisposed() ||
              controller.isRetryDisabled() ||
              args[0]?.placement?.kind === 'client'
            ) {
              return createTab(...args)
            }
            const explicitProfileId =
              typeof args[0]?.profileId === 'string' && args[0].profileId.length > 0
                ? args[0].profileId
                : null
            // Avoid waking the local sidecar only when Default is explicit or already confirmed on the engine.
            const targetsConfirmedDefault =
              explicitProfileId === 'default' ||
              (explicitProfileId === null && controller.isConfirmedDefaultProfile())
            if (
              targetsConfirmedDefault &&
              opensOnPairedDesktop(host, args[0], args[1], engineAvailable())
            ) {
              return createTab(...args)
            }
            const callerSignal = args[1]?.signal
            return controller.ensureStarted(callerSignal).then(() => {
              callerSignal?.throwIfAborted()
              return createTab(...args)
            })
          }
        }
      }
      const clientCommand = orcadClientPageCommand(
        host,
        property,
        forward,
        engineRunning,
        engineCanStream,
        getDefaultProfile,
        engineDormant
      )
      const handler = clientCommand ?? ((...args: unknown[]) => forward(args))
      if (DORMANT_READ_OR_CLOSE_COMMANDS.has(property)) {
        return (...args: unknown[]) => {
          if (controller.isProbePending()) {
            const callerSignal = extractCallerSignal(args)
            return controller.awaitInitialProbe(callerSignal).then(() => {
              callerSignal?.throwIfAborted()
              return Reflect.apply(handler, undefined, args)
            })
          }
          return Reflect.apply(handler, undefined, args)
        }
      }
      return handler
    }
  })
}

function observeDefaultProfileCommand(
  controller: OrcadBrowserSidecarController,
  name: string,
  run: () => unknown
): unknown {
  if (
    name !== 'browserProfileList' &&
    name !== 'browserProfileSetDefault' &&
    name !== 'browserProfileDelete'
  ) {
    return run()
  }
  const startedEpoch = name === 'browserProfileList' ? controller.getDefaultProfileEpoch() : 0
  const setSeq = name === 'browserProfileSetDefault' ? controller.beginDefaultProfileSet() : 0
  if (name === 'browserProfileDelete') {
    controller.beginDefaultProfileDelete()
  }
  const onSuccess = (value: unknown): void => {
    if (name === 'browserProfileDelete') {
      controller.endDefaultProfileDelete(isPlainRecord(value) && value.deleted === true)
      return
    }
    const hasField = isPlainRecord(value) && 'defaultProfileId' in value
    const profileId =
      hasField && typeof value.defaultProfileId === 'string' ? value.defaultProfileId : null
    if (name === 'browserProfileSetDefault') {
      controller.recordDefaultProfileSet(setSeq, profileId, hasField)
      return
    }
    if (hasField) {
      controller.recordDefaultProfileList(startedEpoch, profileId)
    }
  }
  const onError = (): void => {
    if (name === 'browserProfileSetDefault') {
      controller.failDefaultProfileSet()
    } else if (name === 'browserProfileDelete') {
      controller.endDefaultProfileDelete(true)
    }
  }
  try {
    const result = run()
    if (result instanceof Promise) {
      return result.then(
        (value) => {
          onSuccess(value)
          return value
        },
        (error: unknown) => {
          onError()
          throw error
        }
      )
    }
    onSuccess(result)
    return result
  } catch (error) {
    onError()
    throw error
  }
}

function extractCallerSignal(args: unknown[]): AbortSignal | undefined {
  for (const candidate of [args[1], args[2]]) {
    if (candidate instanceof AbortSignal) {
      return candidate
    }
    if (isPlainRecord(candidate) && candidate.signal instanceof AbortSignal) {
      return candidate.signal
    }
  }
  return undefined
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
  const member: unknown = name in commands ? Reflect.get(commands, name) : undefined
  if (!isBrowserCommandMember(member)) {
    throw new BrowserError(BROWSER_UNAVAILABLE_ERROR_CODE, `Unknown browser command: ${name}`)
  }
  return member.call(commands, ...args)
}
