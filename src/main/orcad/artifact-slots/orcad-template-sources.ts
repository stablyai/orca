import { dirname, join } from 'node:path'
import {
  ORCAD_VERIFIED_BROWSER_DRIVER_LAYOUT,
  orcadAgentBrowserTargetName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  ORCAD_TEMPLATE_TARGETS_DIR,
  isOrcadExecutableArtifact,
  orcadArtifactFilenames,
  orcadTemplateCommonFilenames,
  orcadTemplatePackagedRipgrep,
  orcadTemplateTargetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  orcadStandaloneArtifactFilenames,
  orcadStandaloneTemplateCommonFilenames,
  orcadStandaloneTemplateTargetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import type { ArtifactSource, ExpectedSha256 } from './orcad-artifact-source-verification'
import {
  isStandaloneBunTemplateManifest,
  type OrcadTemplateManifest
} from './orcad-template-manifest'
import { OrcadHostUnsupportedError } from '../diagnostics/orcad-host-unavailable'

export function resolveTemplateArtifactSources(
  templateDir: string,
  target: NodeRuntimeTarget,
  manifest: OrcadTemplateManifest,
  mobileWebAssets: readonly string[]
): ArtifactSource[] {
  const targetDir = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target)
  const targetManifest = manifest.targets[target]
  if (!targetManifest) {
    throw new OrcadHostUnsupportedError(`Packaged orcad template does not support ${target}`)
  }
  const packagedRipgrep = orcadTemplatePackagedRipgrep(
    manifest.schemaVersion,
    target,
    targetManifest.packagedRipgrep
  )
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const shared = manifest.packagedCommonPaths
  const targetFiles = new Set(
    standalone
      ? orcadStandaloneTemplateTargetFilenames(target)
      : orcadTemplateTargetFilenames(target)
  )
  const allFilenames = standalone
    ? orcadStandaloneArtifactFilenames(target, mobileWebAssets)
    : orcadArtifactFilenames(target, mobileWebAssets)
  const required = allFilenames.map((filename) => {
    const rel = shared && Object.hasOwn(shared, filename) ? shared[filename] : undefined
    const root =
      rel || filename === packagedRipgrep
        ? dirname(templateDir)
        : targetFiles.has(filename)
          ? targetDir
          : templateDir
    return {
      filename,
      path: join(root, ...(rel ?? filename).split('/')),
      executable: isOrcadExecutableArtifact(filename)
    }
  })
  if (!targetManifest.browserName) {
    return required
  }
  return [
    ...required,
    {
      filename: targetManifest.browserName,
      path: join(
        targetManifest.packagedBrowser ? dirname(templateDir) : targetDir,
        targetManifest.browserName
      ),
      executable: true,
      nestedBrowser: targetManifest.browserDriverLayout === ORCAD_VERIFIED_BROWSER_DRIVER_LAYOUT
    }
  ]
}

export function resolveExpectedTemplateSha256(
  target: NodeRuntimeTarget,
  manifest: OrcadTemplateManifest,
  mobileWebAssets: readonly string[]
): Map<string, ExpectedSha256> {
  const targetManifest = manifest.targets[target]
  if (!targetManifest) {
    throw new OrcadHostUnsupportedError(`Packaged orcad template does not support ${target}`)
  }
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const expected = new Map<string, ExpectedSha256>()
  const commonFiles = standalone
    ? orcadStandaloneTemplateCommonFilenames(mobileWebAssets)
    : orcadTemplateCommonFilenames(mobileWebAssets)
  for (const filename of commonFiles) {
    const sha256 = manifest.commonSha256[filename]
    if (!sha256) {
      throw new Error(`Packaged orcad template manifest omits ${filename}`)
    }
    expected.set(filename, { sha256, label: `orcad template ${filename}` })
  }
  const targetFiles = standalone
    ? orcadStandaloneTemplateTargetFilenames(target)
    : orcadTemplateTargetFilenames(target)
  for (const filename of targetFiles) {
    const sha256 = targetManifest.files[filename]
    if (!sha256) {
      throw new Error(`Packaged orcad template manifest omits ${target} ${filename}`)
    }
    expected.set(filename, { sha256, label: `${target} ${filename}` })
  }
  if (targetManifest.browserName && targetManifest.browserSha256) {
    if (targetManifest.browserName !== orcadAgentBrowserTargetName(target)) {
      throw new Error(`Packaged orcad template ${target} has an unexpected browser filename`)
    }
    expected.set(targetManifest.browserName, {
      sha256: targetManifest.browserSha256,
      label: `${target} browser`
    })
  }
  return expected
}
