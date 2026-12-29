import type { PluginMarketplaceHostInstallPreview } from '../../../../../preload/api/plugins/plugin-host-api'
import { describePluginCapability } from '#shared/plugins/capabilities/plugin-capabilities'
import type { PluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import type { Translate } from '@/i18n/use-translate'
import { pluginCapabilityDescription } from '../presentation/plugin-capability-presentation'
import { updateChanges } from './PluginUpdateCandidate'

/**
 * What an update that needs approval adds, one named line each, as the review dialog and the
 * toast show it. Why the installed manifest is a loaded input, not read here: whoever offers
 * "Approve & update" must have every line in hand before the button exists.
 */
export function pluginUpdateAdditions(
  preview: Pick<
    PluginMarketplaceHostInstallPreview,
    'manifest' | 'accessGrowth' | 'repositoryMoved'
  >,
  installedManifest: PluginManifest | null,
  t: Translate,
  floatingWorkspaceInSettings = false
): { lines: string[]; compared: boolean } {
  const { warnings } = updateChanges(preview, t, installedManifest, floatingWorkspaceInSettings)
  return {
    lines: [
      // Why no URLs: the version link opens the new repository's history, and "Source" names it.
      ...(preview.repositoryMoved
        ? [
            t(
              'auto.components.settings.PluginUpdateAllDialog.movedRepository',
              'Comes from a different repository'
            )
          ]
        : []),
      ...warnings,
      // Why main's grants, unfiltered: its comparison decided approval is needed, so the lines name
      // exactly what it found, even a grant this plugin type can't use yet.
      ...new Set(
        preview.accessGrowth?.addedCapabilities
          ? preview.accessGrowth.addedCapabilities.map((grant) =>
              pluginCapabilityDescription(grant.kind, describePluginCapability(grant), t)
            )
          : (preview.accessGrowth?.capabilities ?? []).map((kind) =>
              pluginCapabilityDescription(kind, kind, t)
            )
      )
    ],
    // Why only a missing comparison: a moved source alone still has a comparison to show.
    compared: preview.accessGrowth !== undefined
  }
}
