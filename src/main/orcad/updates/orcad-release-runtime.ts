import type { OrcadPreflightRuntimeIdentity } from '../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import {
  ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS,
  ORCAD_TARBALL_CORE_ARTIFACTS,
  type OrcadServerTarballManifest
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import type { ExtractedOrcadRelease } from './orcad-release-archive'

/** An update never changes a host's runtime, so the running one decides which releases fit. */
export function installedOrcadRuntime(): OrcadServerTarballManifest['runtime'] {
  return isBunCompiledExecutable() ? 'standalone-bun' : 'node'
}

export function installedOrcadCoreArtifacts(): readonly string[] {
  return installedOrcadRuntime() === 'node'
    ? ORCAD_TARBALL_CORE_ARTIFACTS
    : ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS
}

export function orcadReleaseRuntimeIdentity(
  release: ExtractedOrcadRelease
): OrcadPreflightRuntimeIdentity {
  return release.runtime === 'node'
    ? { runtime: 'node', runtimeVersion: release.nodeVersion }
    : { runtime: 'bun', runtimeVersion: '*' }
}
