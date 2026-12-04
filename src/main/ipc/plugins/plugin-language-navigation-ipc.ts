import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import {
  languageNavigationQuerySchema,
  languageNavigationReleaseSchema,
  languageNavigationRequestIdSchema,
  languageNavigationResultSchema,
  type LanguageNavigationProviderMetadata,
  type LanguageNavigationRelease,
  type LanguageNavigationResult
} from '../../../shared/language-navigation/language-navigation-contract'
import type { PluginLanguageServerContribution } from '../../../shared/plugins/contributions/plugin-language-server-contribution'
import { PluginContentVerifier } from '../../plugins/artifacts/plugin-content-integrity'
import { resolveContainedPluginArtifact } from '../../plugins/artifacts/plugin-contained-artifact'
import { verifyDeclarativePluginContent } from '../../plugins/artifacts/plugin-declarative-content-integrity'
import type { ValidDiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import type { PluginService } from '../../plugins/plugin-service'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { callRuntimeEnvironment } from '../runtime-environments/requests/runtime-environment-transport-routing'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { LanguageNavigationService } from '../../language-navigation/language-navigation-service'
import {
  LANGUAGE_NAVIGATION_UNAVAILABLE,
  queryWorkspaceLanguageNavigation
} from '../../language-navigation/workspace-language-navigation'

type Scope = LanguageNavigationRelease & {
  providerId: string
  pluginKey: string
  fingerprint: string
}

type Owner = {
  id: string
  requests: Map<string, { abort: AbortController; scope: Scope }>
  scopes: Map<string, Scope>
}

function providerId(
  plugin: ValidDiscoveredPlugin,
  server: PluginLanguageServerContribution
): string {
  return `${plugin.pluginKey}/${server.id}`
}

function scopeKey({
  workspaceId,
  runtimeEnvironmentId,
  expectedEnvironmentPairingRevision,
  providerId
}: Scope): string {
  return JSON.stringify([
    workspaceId,
    runtimeEnvironmentId,
    expectedEnvironmentPairingRevision,
    providerId
  ])
}

export function registerPluginLanguageNavigationHandlers(
  pluginService: PluginService,
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar
): void {
  const owners = new Map<number, Owner>()
  const watched = new WeakSet<WebContents>()
  const service = new LanguageNavigationService()
  const verifier = new PluginContentVerifier()
  const { userDataPath } = pluginService.options

  const release = (
    owner: Owner,
    matches: (scope: Scope) => boolean,
    providerOnly = false
  ): void => {
    for (const { abort, scope } of owner.requests.values()) {
      if (matches(scope)) {
        abort.abort()
      }
    }
    for (const [key, scope] of owner.scopes) {
      if (!matches(scope)) {
        continue
      }
      owner.scopes.delete(key)
      const providerId = providerOnly ? scope.providerId : undefined
      if (scope.runtimeEnvironmentId) {
        void callRuntimeEnvironment(
          userDataPath,
          scope.runtimeEnvironmentId,
          'languageNavigation.release',
          {
            clientSession: owner.id,
            workspaceId: scope.workspaceId,
            ...(providerId === undefined ? {} : { providerId })
          },
          4_000,
          scope.expectedEnvironmentPairingRevision,
          undefined,
          { background: true }
        ).catch(() => undefined)
      } else {
        void service.releaseWorkspace(owner.id, scope.workspaceId, providerId)
      }
    }
  }

  const forSender = (sender: WebContents): Owner => {
    const current = owners.get(sender.id)
    if (current) {
      return current
    }
    const owner: Owner = { id: randomUUID(), requests: new Map(), scopes: new Map() }
    const senderId = sender.id
    owners.set(senderId, owner)
    if (!watched.has(sender)) {
      watched.add(sender)
      const dispose = (): void => {
        const previous = owners.get(senderId)
        owners.delete(senderId)
        if (previous) {
          release(previous, () => true)
          void service.releaseClient(previous.id)
        }
      }
      sender.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
        if (isMainFrame && !isSameDocument) {
          dispose()
        }
      })
      sender.on('render-process-gone', dispose)
      sender.once('destroyed', dispose)
    }
    return owner
  }

  const currentPlugin = (scope: Scope, allowRefreshPause = false): ValidDiscoveredPlugin | null => {
    const plugin = pluginService.findApprovedPlugin(scope.pluginKey, allowRefreshPause)
    return plugin?.consentFingerprint === scope.fingerprint ? plugin : null
  }
  const stopWatching = pluginService.onChanged(() => {
    for (const owner of owners.values()) {
      release(owner, (scope) => !currentPlugin(scope, true), true)
    }
  })
  pluginService.disposeLanguageNavigation = async () => {
    stopWatching()
    for (const owner of owners.values()) {
      release(owner, () => true)
    }
    owners.clear()
    await service.dispose()
  }

  ipc.handle(
    'plugins:languageServersList',
    async (): Promise<LanguageNavigationProviderMetadata[]> => {
      await pluginService.whenReady()
      return pluginService
        .getDiscovered()
        .flatMap((entry) => {
          const plugin = entry.pluginKey && pluginService.findApprovedPlugin(entry.pluginKey)
          return plugin
            ? plugin.manifest.contributes.languageServers.map((server) => ({
                id: providerId(plugin, server),
                revision: plugin.consentFingerprint,
                extensions: Object.keys(server.documents),
                documents: server.documents,
                diagnostics: server.diagnostics
              }))
            : []
        })
        .sort((a, b) => a.id.localeCompare(b.id))
    }
  )

  ipc.handle('plugins:languageNavigationCancel', (event, args: unknown) => {
    const { requestId } = languageNavigationRequestIdSchema.parse(args)
    owners.get(event.sender.id)?.requests.get(requestId)?.abort.abort()
  })
  ipc.handle('plugins:languageNavigationRelease', (event, args: unknown) => {
    const input = languageNavigationReleaseSchema.parse(args)
    const owner = owners.get(event.sender.id)
    if (owner) {
      release(
        owner,
        (scope) =>
          scope.workspaceId === input.workspaceId &&
          scope.runtimeEnvironmentId === (input.runtimeEnvironmentId ?? null) &&
          scope.expectedEnvironmentPairingRevision === input.expectedEnvironmentPairingRevision
      )
    }
  })

  ipc.handle(
    'plugins:languageNavigationQuery',
    async (event, args: unknown): Promise<LanguageNavigationResult> => {
      const parsed = languageNavigationQuerySchema.safeParse(args)
      if (!parsed.success) {
        return LANGUAGE_NAVIGATION_UNAVAILABLE
      }
      const {
        requestId,
        runtimeEnvironmentId = null,
        expectedEnvironmentPairingRevision,
        ...input
      } = parsed.data
      if (runtimeEnvironmentId !== null && expectedEnvironmentPairingRevision === undefined) {
        return LANGUAGE_NAVIGATION_UNAVAILABLE
      }
      const [key, contributionId, extra] = input.providerId.split('/')
      const owner = forSender(event.sender)
      const plugin = key && extra === undefined ? pluginService.findApprovedPlugin(key, true) : null
      const server = plugin?.manifest.contributes.languageServers.find(
        ({ id }) => id === contributionId
      )
      if (
        !plugin ||
        !server ||
        (input.kind === 'diagnostic' && !server.diagnostics) ||
        owner.requests.has(requestId)
      ) {
        return LANGUAGE_NAVIGATION_UNAVAILABLE
      }
      const scope = {
        workspaceId: input.workspaceId,
        runtimeEnvironmentId,
        expectedEnvironmentPairingRevision,
        providerId: input.providerId,
        pluginKey: plugin.pluginKey,
        fingerprint: plugin.consentFingerprint
      }
      const abort = new AbortController()
      owner.requests.set(requestId, { abort, scope })
      owner.scopes.set(scopeKey(scope), scope)
      try {
        const requireActive = (): void => {
          abort.signal.throwIfAborted()
          if (!currentPlugin(scope)) {
            throw new Error('Language server plugin is no longer enabled')
          }
        }
        await pluginService.whenReady()
        requireActive()
        let result: LanguageNavigationResult
        if (runtimeEnvironmentId !== null) {
          const reply = await callRuntimeEnvironment(
            userDataPath,
            runtimeEnvironmentId,
            'languageNavigation.query',
            { ...input, clientSession: owner.id, providerVersion: plugin.manifest.version },
            20_000,
            expectedEnvironmentPairingRevision,
            undefined,
            { signal: abort.signal, wake: true, responseTimeoutMs: 40_000 }
          )
          const validated = reply.ok && languageNavigationResultSchema.safeParse(reply.result)
          result = validated && validated.success ? validated.data : LANGUAGE_NAVIGATION_UNAVAILABLE
        } else {
          const command = await resolveContainedPluginArtifact(plugin.rootDir, server.command)
          result = await queryWorkspaceLanguageNavigation(
            service,
            runtime,
            owner.id,
            input,
            {
              id: input.providerId,
              command,
              args: server.args ?? [],
              documents: server.documents,
              diagnostics: server.diagnostics,
              revision: plugin.consentFingerprint,
              verifyBeforeSpawn: async () => {
                await (plugin.isDev
                  ? verifyDeclarativePluginContent(plugin)
                  : verifier.verifyNow(plugin))
                if (!currentPlugin(scope)) {
                  throw new Error('Language server plugin is no longer enabled')
                }
              }
            },
            abort.signal
          )
        }
        requireActive()
        return result
      } catch {
        return LANGUAGE_NAVIGATION_UNAVAILABLE
      } finally {
        owner.requests.delete(requestId)
      }
    }
  )
}
