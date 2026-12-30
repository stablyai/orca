import { useEffect, useState } from 'react'
import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing
} from '../../../../../preload/api/plugins/plugin-host-api'
import { pluginCatalogReleaseError } from '#shared/plugins/catalog/plugin-catalog-release'
import { isSamePluginSource } from '#shared/plugins/catalog/plugin-marketplace'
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
} from '@/store/plugins/installation/plugin-access-profile'
import type { PluginPagePreview } from './use-plugin-catalog'
import { useInstalledPluginManifest } from './use-plugin-contribution-source'
import type { PluginFileMatch } from '../../../../../shared/plugins/contributions/plugin-file-match'
import { pluginPreviewCatalogRevision } from './plugin-preview-cache'

/** A shortcut a plugin binds, by the key as written and the command it runs. */
export type PluginPageShortcut = { key: string; command: string }
/** A command that runs in place of a built-in action (`replaces`), named before consent. */
export type PluginPageReplacement = { command: string; action: string }

/**
 * Whether a fetched preview is the release the page rendered. Preview reads the current catalog,
 * so a page pinned to an older listing must never install or approve what it didn't show.
 */
export function previewMatchesListing(
  preview: PluginMarketplaceHostInstallPreview,
  listing: PluginMarketplaceHostListing
): boolean {
  const { release, source, marketplaceCommit } = listing
  // A newer catalog commit that still pins the shown release did not change this plugin.
  const comparedPreview =
    release && isSamePluginSource(preview.source, source)
      ? { ...preview, marketplaceCommit }
      : preview
  // The preview loads the list of checked versions, which the listing was made without.
  const checkedSince = listing.blockedByKillList?.unchecked && !preview.blockedByKillList
  return (
    !checkedSince &&
    pluginPreviewCatalogRevision(comparedPreview) === pluginPreviewCatalogRevision(listing) &&
    (!release || pluginCatalogReleaseError({ ...preview, release }) === null)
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
    release?.execution ?? '',
    listing.blockedByKillList?.unchecked ?? false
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
      command.keybindings.map((binding) => ({ key: binding.key, command: command.title }))
    )
  } else if (shownPreview) {
    const { commands, keybindings } = shownPreview.manifest.contributes
    shortcuts = keybindings.map((binding) => ({
      key: binding.key,
      command: commands.find((command) => command.id === binding.command)?.title ?? binding.command
    }))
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
    /** Why it may not run or be installed. The preview knows more: a catalog may not say what it adds. */
    block: plugin
      ? plugin.blockedByKillList
      : (shownPreview?.blockedByKillList ?? listing?.blockedByKillList),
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
