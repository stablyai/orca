import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  observeResolvedFilePath,
  observeResolvedFilePathError
} from '../../../filesystem/file-content-observation'
import { applyCodexDaemonOverride } from '../shared-server/codex-daemon-socket-path-guard'
import { normalizeDeprecatedCodexHookFeatureFlag } from '../toml/config-toml-deprecated-hook-flag'
import {
  getTomlSections,
  isRuntimeProjectTomlSection,
  stripRuntimeOwnedTomlSections
} from '../toml/config-toml-runtime-owned-sections'
import {
  rebaseBundledMarketplaceSources,
  rewriteRelativePathConfigValues
} from './codex-config-path-reference-rewrite'
import type { ResolvedCodexHome } from '../../trust/identity/codex-trust-identity'
import {
  getRefusedProjectKeys,
  type CodexConfigMirrorHomes,
  type MirroredCodexConfig
} from './codex-config-mirror-merge'

// How ~/.codex/config.toml is prepared before the managed mirror merges it.

// Resolved once per pass so the merge itself stays pure string work.
export function resolveCodexConfigMirrorHomes(homes: {
  systemHomePath: string
  runtimeHomePath: string
}): CodexConfigMirrorHomes {
  return {
    system: resolveCodexHomeRealPath(dirname(join(homes.systemHomePath, 'config.toml'))),
    runtime: resolveCodexHomeRealPath(homes.runtimeHomePath)
  }
}

function resolveCodexHomeRealPath(path: string): ResolvedCodexHome {
  try {
    return {
      path,
      realPath: observeResolvedFilePath('marketplace-home', path, realpathSync.native(path))
    }
  } catch (error) {
    observeResolvedFilePathError('marketplace-home', path, error)
    return { path, realPath: observeResolvedFilePath('marketplace-home', path, path) }
  }
}

export function prepareSystemConfigForRuntimeMirror(
  config: string,
  systemHome: ResolvedCodexHome,
  resourceLinkHome?: ResolvedCodexHome
): string {
  const prepared = rewriteRelativePathConfigValues(
    normalizeDeprecatedCodexHookFeatureFlag(config),
    systemHome.path
  )
  // WSL guest homes (passed without a runtime home) do not receive host resource links.
  return resourceLinkHome
    ? rebaseBundledMarketplaceSources(prepared, systemHome, resourceLinkHome)
    : prepared
}

// Install re-keys user-hook trust; plugin/project trust carries unchanged.
export function prepareSystemConfigForFreshRuntimeMirror(
  config: string,
  systemHome: ResolvedCodexHome,
  resourceLinkHome?: ResolvedCodexHome
): MirroredCodexConfig {
  const content = stripRuntimeOwnedTomlSections(
    prepareSystemConfigForRuntimeMirror(config, systemHome, resourceLinkHome),
    new Set(),
    { systemHome, runtimeHookTrustKeys: new Set() }
  )
  return {
    content,
    mirroredRefusals: getRefusedProjectKeys(
      getTomlSections(content).filter(isRuntimeProjectTomlSection)
    )
  }
}

/**
 * Why: guard the settings part before runtime tables join it. Hook approvals and project trust are
 * appended after the runtime tables, so a guard re-added at the end made every pass reorder the file.
 * The merge drops a leading BOM anyway; dropping it first lets the guard see a BOM-led features key.
 */
export function guardSystemConfigForRuntimeMerge(
  systemConfig: string,
  runtimeHomePath: string,
  daemonGuarded: boolean
): string {
  return applyCodexDaemonOverride(
    systemConfig.replace(/^\uFEFF/, ''),
    runtimeHomePath,
    daemonGuarded
  )
}
