import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { PluginBlockNotice } from '#shared/plugins/catalog/plugin-kill-list'
import { resolvePluginPanelPathIcon } from '../../../shared/plugins/contributions/plugin-panel-path-icon'
import type { PluginPanelContribution } from '../../../shared/plugins/contributions/plugin-panel-contribution'
import { PLUGIN_CAPABILITY_DESCRIPTIONS } from '../../../shared/plugins/capabilities/plugin-capabilities'
import { needsReconsent } from '../../../shared/plugins/approval/plugin-consent-state'
import { pluginPanelTabKey } from '../../../shared/plugins/frames/plugin-tab-key'
import type { PluginLockfile } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { isInvalidDiscoveredPlugin, type DiscoveredPlugin } from './plugin-discovery'
import { pluginFontSlot } from '../../../shared/plugins/contributions/plugin-font-contribution'
import {
  pluginInstalledImageUrl,
  type PluginHostImages
} from '../../../shared/plugins/images/plugin-image-url'
import { pluginInstalledHostImages } from '../media/plugin-manifest-images'
import { markCommandReplacementOwners } from '../commands/plugin-command-replacement-owners'
import type { PluginListProjectionContext } from './plugin-list-projection-context'
import { listPluginVmRecipeCommands } from '../../../shared/plugins/artifacts/plugin-vm-recipe-artifact'
import { pluginMcpServerListing } from '../../../shared/plugins/contributions/plugin-mcp-server-contribution'
import {
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource,
  pluginSourceLabel,
  splitQualifiedPluginKey
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginCatalogTypes } from '../../../shared/plugins/catalog/plugin-catalog-types'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type {
  PluginHostCustomEditor,
  PluginHostListEntry,
  PluginHostNewFile,
  PluginHostPanel,
  PluginHostStatus
} from '../../../shared/plugins/plugin-list-entry'
import {
  customEditorContentKind,
  customEditorFrame
} from '../../../shared/plugins/contributions/plugin-custom-editor-contribution'
import { pluginExecutionProfile } from '../../../shared/plugins/contributions/plugin-execution-profile'
import { isRequiredTeamPluginInstall } from '../installation/plugin-team-install-policy'
import { installedPluginReleasePolicyError } from '../activation/plugin-activation-policy'

const PLUGIN_LIST_PROJECTION_CONCURRENCY = 4

type PluginLockEntry = PluginLockfile['plugins'][string]

type PluginHostSource = NonNullable<PluginHostListEntry['source']>
type PluginHostVmRecipe = NonNullable<PluginHostListEntry['vmRecipes']>[number]
type Adds<Field extends keyof PluginHostListEntry> = AddedReplyField<PluginHostListEntry, Field>
type AddsNotice<Field extends keyof PluginBlockNotice> = AddedReplyField<PluginBlockNotice, Field>
type AddsRouteConflict = AddedReplyField<
  NonNullable<PluginHostListEntry['linkRoutes']>[number],
  'conflict'
>
type AddsRecipeText = AddedReplyField<PluginHostVmRecipe, 'description'>
type AddsReplaces = AddedReplyField<PluginHostListEntry['commands'][number], 'replaces'>

/** Optional to clients because older hosts lack them; this version sends them for a valid plugin. */
type AlwaysSent =
  | 'customEditors'
  | 'execution'
  | 'fonts'
  | 'hooks'
  | 'linkRoutes'
  | 'mcpServers'
  | 'newFiles'
  | 'statusBarItems'
  | 'types'
  | 'vmRecipes'

function lockEntrySource(
  lockEntry: PluginLockEntry | undefined
): Pick<PluginHostListEntry, 'source'> {
  if (!lockEntry) {
    return {}
  }
  return {
    source: {
      kind: lockEntry.source.kind,
      reference:
        lockEntry.source.kind === 'local-path'
          ? lockEntry.source.path
          : lockEntry.source.kind === 'git'
            ? lockEntry.source.url
            : lockEntry.source.kind === 'marketplace'
              ? pluginSourceLabel(lockEntry.source.plugin)
              : `bundled:${lockEntry.source.bundleId}`,
      ...(lockEntry.source.kind === 'git'
        ? ({ url: lockEntry.source.url } satisfies AddedReplyField<PluginHostSource, 'url'>)
        : lockEntry.source.kind === 'marketplace'
          ? ({
              url: lockEntry.source.plugin.url,
              ...(lockEntry.source.plugin.path
                ? ({ path: lockEntry.source.plugin.path } satisfies AddedReplyField<
                    PluginHostSource,
                    'path'
                  >)
                : {}),
              ...(lockEntry.authorRepository
                ? ({ authorRepository: lockEntry.authorRepository } satisfies AddedReplyField<
                    PluginHostSource,
                    'authorRepository'
                  >)
                : {})
            } satisfies Pick<PluginHostSource, 'path' | 'authorRepository'> &
              AddedReplyField<PluginHostSource, 'url'>)
          : {}),
      resolvedCommit: lockEntry.resolvedCommit,
      contentHash: lockEntry.contentHash,
      ...(lockEntry.source.kind === 'marketplace'
        ? ({
            marketplace: {
              reference: lockEntry.source.marketplace.url,
              ref: lockEntry.source.marketplace.ref,
              resolvedCommit: lockEntry.source.marketplace.resolvedCommit
            }
          } satisfies AddedReplyField<PluginHostSource, 'marketplace'>)
        : {})
    }
  }
}

const devChangeCountOf = (plugin: DiscoveredPlugin) =>
  plugin.devChangeCount === undefined
    ? {}
    : ({ devChangeCount: plugin.devChangeCount } satisfies Adds<'devChangeCount'>)

const withImages = (images: PluginHostImages | undefined) =>
  images ? ({ images } satisfies Adds<'images'>) : {}

/** Sent only when an html panel asked to keep its page while hidden (`whenHidden: "keep"`);
 *  a components panel ignores it. */
function projectPluginPanelRetention(
  panel: Pick<PluginPanelContribution, 'whenHidden' | 'ui'>
): Pick<PluginHostPanel, 'retainWhenHidden'> {
  return panel.whenHidden === 'keep' && panel.ui !== 'components' ? { retainWhenHidden: true } : {}
}

/** A name stays in `icon`; a path icon goes to `iconPath` so older clients never see an object. */
export function projectPluginPanelIcon(
  icon: PluginPanelContribution['icon']
): Pick<PluginHostPanel, 'icon' | 'iconPath'> {
  if (typeof icon === 'string') {
    return { icon }
  }
  const iconPath = icon ? resolvePluginPanelPathIcon(icon) : null
  return iconPath ? { iconPath } : {}
}

export async function buildPluginList(
  service: PluginListProjectionContext,
  lock: PluginLockfile,
  discovered: readonly DiscoveredPlugin[] = service.getDiscovered()
): Promise<PluginHostListEntry[]> {
  const consents = {
    pluginConsents: service.options.getPluginConsents(),
    disabledPlugins: service.options.getDisabledPlugins()
  }
  const entries = await mapWithConcurrency(
    discovered,
    PLUGIN_LIST_PROJECTION_CONCURRENCY,
    async (plugin, index): Promise<PluginHostListEntry> => {
      if (isInvalidDiscoveredPlugin(plugin)) {
        // Invalid dev paths may expose private absolute paths; use opaque identities for clients.
        const fallbackKey = plugin.pluginKey ?? `invalid-development-plugin-${index + 1}`
        // Why the lock entry: it says which catalog installed it, so the list can offer an update.
        const lockEntry =
          !plugin.isDev && plugin.pluginKey ? lock.plugins[plugin.pluginKey] : undefined
        return {
          pluginKey: fallbackKey,
          consentFingerprint: null,
          name: fallbackKey,
          version: lockEntry?.version ?? '0.0.0',
          publisher: '',
          status: 'invalid' as const,
          needsReconsent: false,
          ...(isRequiredTeamPluginInstall(lockEntry)
            ? ({ requiredByTeam: true as const } satisfies Adds<'requiredByTeam'>)
            : {}),
          error: plugin.error,
          isDev: plugin.isDev,
          ...devChangeCountOf(plugin),
          official: false,
          bundled: false,
          capabilities: [],
          panels: [],
          customEditors: [],
          newFiles: [],
          commands: [],
          hasWorker: false,
          vmRecipes: [],
          linkRoutes: [],
          restarts: 0,
          ...lockEntrySource(lockEntry)
        }
      }
      const activation = service.activationState(plugin)
      const worker = service.workerState(plugin.pluginKey)
      const activationError = service.activationError(plugin.pluginKey)
      const killListEntry = service.options.getPluginKillListEntry?.(plugin.pluginKey) ?? null
      const releasePolicyError =
        activation === 'disabled' && !killListEntry
          ? installedPluginReleasePolicyError(plugin)
          : null
      let status: PluginHostStatus
      if (activation === 'disabled') {
        status = 'disabled'
      } else if (activation === 'pending') {
        status = 'pending'
      } else if (worker.state === 'errored' || activationError) {
        status = 'errored'
      } else if (worker.state === 'restarting') {
        status = 'restarting'
      } else {
        status = worker.state === 'running' ? 'running' : 'idle'
      }
      const candidateLockEntry = lock.plugins[plugin.pluginKey]
      // Show provenance only for current immutable bytes; dev overrides cannot inherit installed attribution.
      const lockEntry =
        candidateLockEntry &&
        !plugin.isDev &&
        plugin.contentHash !== null &&
        candidateLockEntry.contentHash === plugin.contentHash
          ? candidateLockEntry
          : undefined
      // Why format 2 only: the image protocol serves no format 1 image, so a URL would 404.
      const contributionIcon = (slot: string, path: string | undefined) =>
        path !== undefined && plugin.manifest.manifestVersion === 2
          ? ({
              icon: pluginInstalledImageUrl(plugin.pluginKey, plugin.contentHash ?? 'dev', slot)
            } satisfies AddedReplyField<PluginHostCustomEditor & PluginHostNewFile, 'icon'>)
          : {}
      const bundled = lockEntry?.source.kind === 'bundled'
      const managedByTeams =
        lockEntry?.source.kind === 'marketplace'
          ? service.options.getCatalogManagingTeams?.(lockEntry.source.marketplace)
          : undefined
      const official =
        bundled ||
        (lockEntry?.source.kind === 'marketplace' &&
          isOfficialMarketplaceGitSource(lockEntry.source.marketplace.url) &&
          isOfficialOrganizationGitSource(lockEntry.source.plugin.url))
      return {
        pluginKey: plugin.pluginKey,
        consentFingerprint: plugin.consentFingerprint,
        name: plugin.manifest.name,
        version: plugin.manifest.version,
        publisher: splitQualifiedPluginKey(plugin.pluginKey)?.publisher ?? '',
        ...(managedByTeams ? ({ managedByTeams } satisfies Adds<'managedByTeams'>) : {}),
        ...(plugin.manifest.description
          ? ({ description: plugin.manifest.description } satisfies Adds<'description'>)
          : {}),
        execution: pluginExecutionProfile(plugin.manifest),
        types: pluginCatalogTypes(plugin.manifest),
        ...withImages(
          pluginInstalledHostImages(plugin.pluginKey, plugin.contentHash, plugin.manifest)
        ),
        ...(plugin.manifest.license
          ? ({ license: plugin.manifest.license } satisfies Adds<'license'>)
          : {}),
        ...(plugin.manifest.homepage
          ? ({ homepage: plugin.manifest.homepage } satisfies Adds<'homepage'>)
          : {}),
        ...(plugin.manifest.repository
          ? ({ repository: plugin.manifest.repository } satisfies Adds<'repository'>)
          : {}),
        status,
        needsReconsent: needsReconsent(plugin.pluginKey, plugin.consentFingerprint, consents),
        ...(isRequiredTeamPluginInstall(lockEntry)
          ? ({ requiredByTeam: true as const } satisfies Adds<'requiredByTeam'>)
          : {}),
        ...(status === 'errored'
          ? ({
              error: activationError ?? 'plugin worker crashed repeatedly'
            } satisfies Adds<'error'>)
          : {}),
        isDev: plugin.isDev,
        ...devChangeCountOf(plugin),
        official,
        bundled,
        capabilities: plugin.manifest.capabilities.map((capability) => ({
          kind: capability.kind,
          description: PLUGIN_CAPABILITY_DESCRIPTIONS[capability.kind]
        })),
        panels: plugin.manifest.contributes.panels.map((panel) => ({
          id: panel.id,
          title: panel.title,
          ...projectPluginPanelIcon(panel.icon),
          tabKey: pluginPanelTabKey(plugin.pluginKey, panel.id),
          ...projectPluginPanelRetention(panel),
          ...(panel.placement === 'page' ? { placement: 'page' as const } : {})
        })),
        customEditors: plugin.manifest.contributes.customEditors.map((editor, index) => ({
          id: editor.id,
          title: editor.title,
          extensions: editor.extensions,
          filenames: editor.filenames,
          priority: editor.priority ?? 'default',
          contentKind: customEditorContentKind(editor),
          frame: customEditorFrame(editor),
          ...contributionIcon(`editor-${index}`, editor.icon)
        })),
        newFiles: plugin.manifest.contributes.newFiles.map((newFile, index) => ({
          id: newFile.id,
          title: newFile.title,
          extension: newFile.extension,
          ...contributionIcon(`new-file-${index}`, newFile.icon)
        })),
        fonts: plugin.manifest.contributes.fonts.map((font, familyIndex) => ({
          family: font.family,
          faces: font.faces.map((face, faceIndex) => ({
            // Why the change count for dev folders: their URL is otherwise fixed, so an edited
            // font would keep its loaded face.
            url: `${pluginInstalledImageUrl(
              plugin.pluginKey,
              plugin.contentHash ?? 'dev',
              pluginFontSlot(familyIndex, faceIndex)
            )}${plugin.isDev ? `?v=${plugin.devChangeCount ?? 0}` : ''}`,
            weight: face.weight ?? '400',
            style: face.style ?? 'normal'
          }))
        })),
        commands: service.contentPacks.commands.preview(plugin.pluginKey).map((command) => ({
          id: command.id,
          title: command.title,
          context: command.context,
          handler: command.handler,
          keybindings: command.keybindings,
          ...(command.replaces ? ({ replaces: command.replaces } satisfies AddsReplaces) : {})
        })),
        statusBarItems: plugin.manifest.contributes.statusBarItems,
        hooks: plugin.manifest.contributes.hooks.map((hook) => hook.event),
        hasWorker: Boolean(plugin.manifest.main),
        mcpServers: plugin.manifest.contributes.mcpServers.map(pluginMcpServerListing),
        ...(plugin.manifest.contributes.chatApps?.length
          ? { chatApps: plugin.manifest.contributes.chatApps.map(({ id, name }) => ({ id, name })) }
          : {}),
        vmRecipes: service.contentPacks.vmRecipes.preview(plugin.pluginKey).map(({ recipe }) => ({
          id: recipe.id,
          name: recipe.name,
          ...(recipe.description
            ? ({ description: recipe.description } satisfies AddsRecipeText)
            : {}),
          commands: listPluginVmRecipeCommands(recipe)
        })),
        // Why the manifest: the registry is empty while plugins are off, and consent must list every route.
        linkRoutes: plugin.manifest.contributes.linkRoutes.map((route) => ({
          ...route,
          ...(service.contentPacks.linkRoutes
            .declared(plugin.pluginKey)
            .some((declared) => declared.hostname === route.hostname && declared.conflict)
            ? ({ conflict: true as const } satisfies AddsRouteConflict)
            : {})
        })),
        restarts: worker.restarts,
        ...(killListEntry
          ? ({
              blockedByKillList: {
                reason: killListEntry.reason,
                ...(killListEntry.team
                  ? ({ team: true as const } satisfies AddsNotice<'team'>)
                  : {}),
                ...(killListEntry.advisoryUrl
                  ? ({ advisoryUrl: killListEntry.advisoryUrl } satisfies AddsNotice<'advisoryUrl'>)
                  : {})
              }
            } satisfies Adds<'blockedByKillList'>)
          : releasePolicyError
            ? ({
                blockedByKillList: { reason: releasePolicyError, team: true as const }
              } satisfies Adds<'blockedByKillList'>)
            : {}),
        ...lockEntrySource(lockEntry)
      } satisfies PluginHostListEntry & AddedReplyField<PluginHostListEntry, AlwaysSent>
    }
  )
  const orderedEntries = entries.toSorted(
    (a, b) =>
      (lock.plugins[a.pluginKey]?.installedAt ?? Infinity) -
        (lock.plugins[b.pluginKey]?.installedAt ?? Infinity) ||
      (a.pluginKey < b.pluginKey ? -1 : a.pluginKey > b.pluginKey ? 1 : 0)
  )
  return markCommandReplacementOwners(orderedEntries, lock, (pluginKey, line) =>
    service.captureLog(pluginKey)('warn', line)
  )
}
