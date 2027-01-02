import { isPlainRecord } from '#shared/validation/plain-record'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { closeBrowserPageWithoutEngine } from '../runtime/browser/client-pages/browser-client-page-close'
import {
  browserUnavailableError,
  runtimeBrowserCommandsFactoryIsAvailable,
  setRuntimeBrowserCommandsFactory
} from '../runtime/browser/installation/runtime-browser-commands-factory'
import { setBrowserHostClientProfileResolver } from '../runtime/browser-host/profiles/browser-host-client-profile-metadata'
import { getLoadedBrowserSessionRegistry } from '../browser/loaded-browser-singletons'
import { setManagedBrowserProfileDeleter } from '../runtime/browser-host/profiles/managed-browser-profile-removal'
import { loadBrowserHub } from '../browser/hub/browser-hub-loader'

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
    throw new TypeError(`Unknown RuntimeBrowserCommands method: ${name}`)
  }
  return member.call(commands, ...args)
}

function createLazyRuntimeBrowserCommands(host: RuntimeBrowserCommandHost): RuntimeBrowserCommands {
  let instancePromise: Promise<RuntimeBrowserCommands> | null = null
  const load = (): Promise<RuntimeBrowserCommands> => {
    if (!instancePromise) {
      const pending = Promise.all([
        import('../runtime/browser/commands/browser-commands'),
        loadBrowserHub(),
        host.ensureAgentBrowserBridge?.() ?? Promise.resolve(null)
      ])
        .then(([{ RuntimeBrowserCommands }]) => new RuntimeBrowserCommands(host))
        .catch((error: unknown) => {
          if (instancePromise === pending) {
            instancePromise = null
          }
          throw error
        })
      instancePromise = pending
    }
    return instancePromise
  }

  const target: RuntimeBrowserCommands = Object.create(null)
  return new Proxy(target, {
    has: (_target, property) => typeof property === 'string' && property !== 'then',
    get: (_target, property) => {
      if (property === 'then' || typeof property !== 'string') {
        return undefined
      }
      return async (...args: unknown[]) => {
        if (!runtimeBrowserCommandsFactoryIsAvailable()) {
          if (property === 'browserTabClose') {
            const raw = isPlainRecord(args[0]) ? args[0] : {}
            return closeBrowserPageWithoutEngine(
              host,
              {
                ...(typeof raw.page === 'string' ? { page: raw.page } : {}),
                ...(typeof raw.worktree === 'string' ? { worktree: raw.worktree } : {})
              },
              browserUnavailableError
            )
          }
          throw browserUnavailableError()
        }
        return callBrowserCommand(await load(), property, args)
      }
    }
  })
}

// Browser commands, extension commands and profile removal all act on the hub's sessions and guests.
async function importWithBrowserHub<T>(load: () => Promise<T>): Promise<T> {
  const [loaded] = await Promise.all([load(), loadBrowserHub()])
  return loaded
}

/** Installs desktop browser command factories while deferring Chromium command/extension modules until first use. */
export function installElectronBrowserCommands(): void {
  setRuntimeBrowserCommandsFactory(createLazyRuntimeBrowserCommands, {
    supportsEngineCapability: () => true,
    clientHosting: true,
    extensions: {
      list: async (params) =>
        (
          await importWithBrowserHub(
            () => import('../browser/extensions/browser-extension-commands')
          )
        ).desktopBrowserExtensions.list(params),
      reload: async (params) =>
        (
          await importWithBrowserHub(
            () => import('../browser/extensions/browser-extension-commands')
          )
        ).desktopBrowserExtensions.reload(params)
    }
  })
  setBrowserHostClientProfileResolver((browserProfileId) => {
    const profile = getLoadedBrowserSessionRegistry()?.getProfile(browserProfileId)
    return profile ? { id: profile.id, label: profile.label, scope: profile.scope } : undefined
  })
  setManagedBrowserProfileDeleter(async (owner) =>
    (
      await importWithBrowserHub(
        () => import('../browser/sessions/profiles/browser-managed-session-profiles')
      )
    ).deleteManagedBrowserProfile(owner)
  )
}
