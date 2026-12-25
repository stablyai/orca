import { useEffect, useState } from 'react'
import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing
} from '../../../../../preload/api/plugins/plugin-host-api'
import { pluginExecutionProfile } from '../../../../../shared/plugins/contributions/plugin-execution-profile'
import { PLUGIN_CONTRIBUTION_SUMMARY_LIMIT } from '../../../../../shared/plugins/contributions/plugin-contribution-summary'
import {
  servedPluginHostImages,
  type PluginHostImages
} from '../../../../../shared/plugins/images/plugin-image-url'
import type { PluginListEntry } from '../list/plugin-list-entries'
import {
  installedPluginTrust,
  pluginPageExecutionProfile,
  pluginPointsFromManifest,
  pluginPointsFromSummary,
  pluginTrust,
  type PluginTrust
} from '../presentation/plugin-access-profile'
import type { PluginPagePreview } from './use-plugin-catalog'
import { useInstalledPluginManifest } from './use-plugin-contribution-source'
import type { PluginFileMatch } from '../../../../../shared/plugins/contributions/plugin-file-match'
import { pluginPreviewCatalogRevision } from './plugin-preview-cache'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import type {
  KeybindingOverrides,
  PluginKeybindingActionId
} from '../../../../../shared/keybindings/types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { effectivePluginCommandShortcutKeys } from '../presentation/plugin-keybinding-conflicts'

/** A shortcut a plugin binds, by the key as written and the command it runs. */
export type PluginPageShortcut = {
  key: string
  command: string
  /** The command's keybinding action, when the command id is known; a saved override replaces `key` at dispatch. */
  actionId?: PluginKeybindingActionId
}
/** A command that runs in place of a built-in action (`replaces`), named before consent. */
export type PluginPageReplacement = { command: string; action: string }

/** Effective chords for one command: a saved override replaces the declared ones, even when none were declared. */
function shortcutsForCommand(
  title: string,
  declaredKeys: readonly string[],
  actionId: PluginKeybindingActionId,
  overrides: KeybindingOverrides
): PluginPageShortcut[] {
  return effectivePluginCommandShortcutKeys(declaredKeys, actionId, overrides).map((key) => ({
    key,
    command: title,
    actionId
  }))
}

/**
 * Whether a fetched preview is the release the page rendered. Preview reads the current catalog,
 * so a page pinned to an older listing must never install or approve what it didn't show.
 */
export function previewMatchesListing(
  preview: PluginMarketplaceHostInstallPreview,
  listing: PluginMarketplaceHostListing
): boolean {
  if (pluginPreviewCatalogRevision(preview) !== pluginPreviewCatalogRevision(listing)) {
    return false
  }
  return (
    !listing.release ||
    (preview.resolvedCommit === listing.release.commit &&
      preview.contentHash === listing.release.contentHash &&
      pluginExecutionProfile(preview.manifest) === listing.release.execution)
  )
}

/** Everything a listing vouches for that the page shows; any change is a different release. */
function listingIdentity(listing: PluginMarketplaceHostListing): string {
  const release = listing.release
  return [
    listing.marketplaceSourceId,
    pluginPreviewCatalogRevision(listing),
    release?.commit ?? '',
    release?.contentHash ?? '',
    release?.execution ?? ''
  ].join(':')
}

/** Everything a plugin page shows, pinned to the listing it opened on. */
export function usePluginPageModel({
  entry,
  fetchPreview,
  refreshing,
  reloadCatalog
}: {
  entry: PluginListEntry
  fetchPreview: (listing: PluginMarketplaceHostListing) => Promise<PluginPagePreview>
  /** A catalog refresh is in flight; what the page shows may be about to change. */
  refreshing: boolean
  /** Rereads the host's catalog; resolves the listings it shows, or null when the read failed. */
  reloadCatalog: () => Promise<readonly PluginMarketplaceHostListing[] | null>
}) {
  const plugin = entry.installed
  const keybindingOverrides = useAppStoreKey('keybindings')
  // Why pinned: a catalog refresh mid-view must never swap the rows above an armed button.
  const [pinned, setPinned] = useState(entry)
  const shownEntry = plugin ? entry : pinned
  const listing = shownEntry.listing
  const [preview, setPreview] = useState<PluginMarketplaceHostInstallPreview | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  // Why: Show newer before the list has the newer release rereads the catalog, then waits for
  // the reread entry to arrive; 'failed' is a reread that failed or brought nothing newer.
  const [reread, setReread] = useState<'idle' | 'reading' | 'awaiting' | 'failed'>('idle')

  useEffect(() => {
    if (plugin || !listing) {
      return
    }
    let stale = false
    setPreview(null)
    setPreviewFailed(false)
    void fetchPreview(listing).then((result) => {
      if (!stale) {
        setPreview(result.ok ? result.preview : null)
        setPreviewFailed(!result.ok)
      }
    })
    return () => {
      stale = true
    }
  }, [plugin, listing, fetchPreview, previewAttempt])

  const installedManifest = useInstalledPluginManifest(plugin)
  const previewMatches = preview && listing ? previewMatchesListing(preview, listing) : null
  const newerListed =
    !plugin &&
    entry.listing !== null &&
    pinned.listing !== null &&
    listingIdentity(entry.listing) !== listingIdentity(pinned.listing)
  // Why a mismatched preview counts too: it is the catalog's newer release, not what is shown.
  const stale = newerListed || previewMatches === false

  // Why during render: the reloaded entry arrives as a prop and must replace the old one before
  // it paints. Safe without another click: a stale page is disarmed, so no armed button swaps.
  if ((reread === 'reading' || reread === 'awaiting') && newerListed) {
    setPinned(entry)
    setReread('idle')
  }
  const showNewer = (): void => {
    if (newerListed) {
      setPinned(entry)
      setReread('idle')
      return
    }
    // Why reread: the preview read a newer catalog than the list, so this entry is still the old one.
    const shown = pinned.listing
    setReread('reading')
    void reloadCatalog().then((listings) => {
      const next = listings?.find(
        (candidate) =>
          candidate.marketplaceSourceId === shown?.marketplaceSourceId &&
          candidate.pluginKey === shown?.pluginKey
      )
      const newer =
        next !== undefined && shown !== null && listingIdentity(next) !== listingIdentity(shown)
      // Why say so when nothing newer came back: the click must never look ignored.
      setReread((state) => (state === 'reading' ? (newer ? 'awaiting' : 'failed') : state))
    })
  }
  // Why disarm while refreshing: the listing under the button may be replaced any moment.
  const disarmed = stale || refreshing
  // Why the mismatched preview is ignored: its rows would describe a release the page isn't on.
  const shownPreview = previewMatches === false ? null : preview
  const summary = listing?.release?.contributes

  const execution = pluginPageExecutionProfile({
    installed: plugin,
    installedManifest,
    listing,
    previewManifest: shownPreview?.manifest ?? null
  })
  let trust: PluginTrust | null
  if (plugin) {
    trust =
      plugin.execution === undefined && installedManifest === undefined
        ? null
        : installedPluginTrust(plugin, installedManifest)
  } else {
    trust = pluginTrust({
      execution,
      // Why the manifest first: the summary is capped, so a full one may still omit points.
      points: shownPreview
        ? pluginPointsFromManifest(shownPreview.manifest)
        : summary && summary.length < PLUGIN_CONTRIBUTION_SUMMARY_LIMIT
          ? pluginPointsFromSummary(summary)
          : null,
      hasWorker: shownPreview ? shownPreview.manifest.main !== undefined : false
    })
  }

  // Why the summary first: install refuses a manifest that asks for anything else.
  const capabilities = plugin
    ? plugin.capabilities
    : (listing?.release?.capabilities?.map((kind) => ({ kind, description: kind })) ??
      shownPreview?.manifest.capabilities.map((capability) => ({
        kind: capability.kind,
        description: capability.kind
      })) ??
      null)

  let shortcuts: PluginPageShortcut[] | null
  if (plugin) {
    shortcuts = plugin.commands.flatMap((command) =>
      shortcutsForCommand(
        command.title,
        command.keybindings.map((binding) => binding.key),
        pluginCommandKeybindingActionId(plugin.pluginKey, command.id),
        keybindingOverrides
      )
    )
  } else if (shownPreview) {
    const { commands, keybindings } = shownPreview.manifest.contributes
    const knownIds = new Set(commands.map((command) => command.id))
    shortcuts = [
      ...commands.flatMap((command) =>
        shortcutsForCommand(
          command.title,
          keybindings
            .filter((binding) => binding.command === command.id)
            .map((binding) => binding.key),
          pluginCommandKeybindingActionId(shownPreview.pluginKey, command.id),
          keybindingOverrides
        )
      ),
      // Why orphans stay: a binding naming no command still binds, shown under the id it names.
      ...[...new Set(keybindings.map((binding) => binding.command))]
        .filter((commandId) => !knownIds.has(commandId))
        .flatMap((commandId) =>
          shortcutsForCommand(
            commandId,
            keybindings
              .filter((binding) => binding.command === commandId)
              .map((binding) => binding.key),
            pluginCommandKeybindingActionId(shownPreview.pluginKey, commandId),
            keybindingOverrides
          )
        )
    ]
  } else {
    shortcuts =
      summary
        ?.filter((item) => item.kind === 'keybindings')
        .map((item) => ({ key: item.name, command: item.detail ?? item.name })) ?? null
  }

  const replacingCommands = plugin?.commands ?? shownPreview?.manifest.contributes.commands
  const replacements: PluginPageReplacement[] | null = replacingCommands
    ? replacingCommands.flatMap((command) =>
        command.replaces ? [{ command: command.title, action: command.replaces }] : []
      )
    : null

  // Extensions and file names the plugin's custom editors open and edit, named in the consent.
  const customEditors: readonly PluginFileMatch[] | undefined = plugin
    ? (plugin.customEditors ?? [])
    : shownPreview?.manifest.contributes.customEditors
  const editorFileTypes = customEditors
    ? customEditors.flatMap((editor) => [...editor.extensions, ...editor.filenames])
    : (summary
        ?.filter((item) => item.kind === 'customEditors')
        .flatMap((item) => (item.detail ? item.detail.split(', ') : [])) ?? null)

  const images: PluginHostImages | undefined = servedPluginHostImages(
    plugin?.images ?? listing?.images ?? shownPreview?.images
  )
  return {
    entry: shownEntry,
    plugin,
    listing,
    preview: shownPreview,
    previewFailed,
    retryPreview: () => setPreviewAttempt((attempt) => attempt + 1),
    showNewer,
    /** Show newer is rereading the catalog. */
    rereading: reread === 'reading',
    /** Show newer's reread failed or brought nothing newer; the button stays to try again. */
    rereadFailed: reread === 'failed',
    stale,
    disarmed,
    execution,
    /** The manifest the page describes, once read. */
    manifest: plugin ? installedManifest : shownPreview?.manifest,
    trust,
    capabilities,
    shortcuts,
    replacements,
    editorFileTypes: editorFileTypes ? [...new Set(editorFileTypes)] : null,
    images
  }
}
