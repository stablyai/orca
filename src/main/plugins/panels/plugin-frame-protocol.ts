import { stat } from 'node:fs/promises'
import {
  PLUGIN_FRAME_ASSET_MAX_BYTES,
  PLUGIN_FRAME_CHECKED_MAX_BYTES,
  PLUGIN_SOURCE_MODULE_MAX_BYTES
} from '../../../shared/plugins/frames/plugin-frame-entry-limits'
import {
  parsePluginFrameUrl,
  type PluginFrameUrlTarget,
  PLUGIN_DECLARATIVE_HOST_FILE,
  PLUGIN_DECLARATIVE_RUNTIME_FILE
} from '../../../shared/plugins/frames/plugin-frame-guest'
import { buildPluginDeclarativeHostBody } from '../../../shared/plugins/frames/plugin-declarative-host-document'
import {
  buildPluginGuestShellHtml,
  type PluginFrameSurface
} from '../../../shared/plugins/frames/plugin-panel-shell'
import type { PluginFrameTheme } from '../../../shared/plugins/frames/plugin-frame-bridge'
import { isPluginSourceModulePath } from '../../../shared/plugins/frames/plugin-frame-source-modules'
import { normalizePluginManifestEntryPath } from '../../../shared/plugins/installation/plugin-path-safety'
import { errorMessage } from '../../../shared/errors/error-message'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import {
  readBoundedFileBytes,
  readContainedPluginArtifactBytes,
  resolveContainedPluginArtifact
} from '../artifacts/plugin-contained-artifact'
import {
  createPluginFrameIntegrity,
  matchesVerifiedDigest,
  resolveVerifiedPluginArtifact,
  verifyPluginFrameTree,
  type PluginFrameTreeVerifier
} from './frame-serving/plugin-frame-integrity'
import { createPluginFrameAdmission } from './frame-serving/plugin-frame-admission'
import {
  bufferedResponse,
  busy,
  notFound,
  streamedResponse
} from './frame-serving/plugin-frame-responses'
import {
  HTML_CONTENT_TYPE,
  isCheckedPluginFrameType,
  JAVASCRIPT_CONTENT_TYPE,
  pluginFrameContentType
} from './frame-serving/plugin-frame-content-types'
import {
  createPluginSourceModuleCompiler,
  type PluginSourceModuleCompiler
} from './frame-serving/plugin-frame-module-transform'
import {
  pluginAliasPathIn,
  pluginFileExistsIn,
  pluginSourceModuleDocumentBody,
  PLUGIN_SOURCE_MODULE_QUERY
} from './frame-serving/plugin-frame-source-serving'
import { isFileMissing } from '../../../shared/errors/errno-code'

export type PluginFrameProtocolDependencies = {
  /** Installed, enabled and consented plugins only. */
  findApprovedPluginByFrameKey: (frameKey: string) => ValidDiscoveredPlugin | null
  /** Defaults to hashing the tree with per-file digests (plugin-frame-integrity.ts). */
  verifyTree?: PluginFrameTreeVerifier
  stillApproved?: (plugin: ValidDiscoveredPlugin) => boolean
  log?: (pluginKey: string, line: string) => void
  now?: () => number
  /** The host's current theme, baked into each document so the first paint matches. */
  currentTheme?: () => PluginFrameTheme | null
  /** Bytes of resources/plugins/declarative/orca-runtime.mjs, the guest `orca` module. */
  readDeclarativeRuntime?: () => Promise<Uint8Array>
  /** Transpiles `.ts/.tsx/.mts/.jsx`; shared across sessions so its cache is too. */
  compileSourceModule?: PluginSourceModuleCompiler
}

const defaultSourceModuleCompiler = createPluginSourceModuleCompiler()

// Why: on these file systems `Editor.HTML` serves the same file as the declared `editor.html`.
const CASE_INSENSITIVE_PATHS = process.platform === 'darwin' || process.platform === 'win32'
const NORMALIZATION_INSENSITIVE_PATHS = process.platform === 'darwin'

function samePath(manifestPath: string, framePath: string): boolean {
  const path = normalizePluginManifestEntryPath(manifestPath)
  if (NORMALIZATION_INSENSITIVE_PATHS) {
    return path.normalize('NFC').toLowerCase() === framePath.normalize('NFC').toLowerCase()
  }
  return CASE_INSENSITIVE_PATHS
    ? path.toLowerCase() === framePath.toLowerCase()
    : path === framePath
}

/** A declared custom-editor entry gets the editor API; every other document is a panel. */
function documentSurface(plugin: ValidDiscoveredPlugin, relativePath: string): PluginFrameSurface {
  return plugin.manifest.contributes.customEditors.some((editor) =>
    samePath(editor.entry, relativePath)
  )
    ? 'editor'
    : 'panel'
}

/** A declared HTML entry is a document whatever its extension (`dist/panel` included). */
function isDeclaredFrameEntry(plugin: ValidDiscoveredPlugin, relativePath: string): boolean {
  const { panels, customEditors } = plugin.manifest.contributes
  return (
    customEditors.some((editor) => samePath(editor.entry, relativePath)) ||
    panels.some((panel) => panel.ui !== 'components' && samePath(panel.entry, relativePath))
  )
}

type FrameAsset = {
  target: PluginFrameUrlTarget
  pluginKey: string
  relativePath: string
  isSourceModule: boolean
  isDocument: boolean
  contentType: string
  /** Read from disk as the guest consumes it, so it holds its slot until the body ends. */
  streamed: boolean
}

/**
 * Serves `orca-plugin-frame://<key>/<path>` from the plugin root with the same containment and
 * content-integrity checks as panel entries. Anything else, including `__orca/`, is 404.
 */
export function createPluginFrameRequestHandler(
  dependencies: PluginFrameProtocolDependencies,
  /** The partition's key: a session only ever serves its own plugin. */
  sessionFrameKey: string
): (request: Request) => Promise<Response> {
  const now = dependencies.now ?? (() => Date.now())
  const integrity = createPluginFrameIntegrity(
    dependencies.verifyTree ?? verifyPluginFrameTree,
    now
  )
  const admit = createPluginFrameAdmission()
  const classify = (request: Request): FrameAsset | null => {
    const target = parsePluginFrameUrl(request.url)
    if (!target || target.frameKey !== sessionFrameKey) {
      return null
    }
    const plugin = dependencies.findApprovedPluginByFrameKey(target.frameKey)
    if (!plugin) {
      return null
    }
    const relativePath = target.segments.join('/')
    const isSourceModule = isPluginSourceModulePath(relativePath)
    // Why a query, not request headers: guest navigations reach the handler without sec-fetch-*.
    const isDocument =
      isDeclaredFrameEntry(plugin, relativePath) &&
      (!isSourceModule || !new URL(request.url).searchParams.has(PLUGIN_SOURCE_MODULE_QUERY))
    const contentType = isDocument
      ? HTML_CONTENT_TYPE
      : isSourceModule
        ? JAVASCRIPT_CONTENT_TYPE
        : pluginFrameContentType(relativePath)
    const streamed = !target.reserved && !isDocument && !isCheckedPluginFrameType(contentType)
    return {
      target,
      pluginKey: plugin.pluginKey,
      relativePath,
      isSourceModule,
      isDocument,
      contentType,
      streamed
    }
  }
  const serve = async (
    request: Request,
    asset: FrameAsset,
    stream: () => () => void
  ): Promise<Response> => {
    const { target, relativePath, isSourceModule, isDocument, contentType } = asset
    // Why again: the plugin may be updated or its consent revoked while the request waited.
    const plugin = dependencies.findApprovedPluginByFrameKey(sessionFrameKey)
    if (!plugin) {
      return notFound()
    }
    if (target.reserved) {
      const body = await readOrcaFile(dependencies, plugin, target.segments, request.url)
      return body ? bufferedResponse(request, body.contentType, body.bytes) : notFound()
    }
    try {
      // Why: a navigation re-verifies like a panel entry; a fetch of an .html file is an asset
      // and rides the last check, so it cannot force a whole-tree re-hash per request.
      const digests = await integrity(plugin, isNavigationRequest(request))
      if (asset.streamed) {
        const path = await resolveContainedPluginArtifact(
          plugin.rootDir,
          relativePath,
          PLUGIN_FRAME_ASSET_MAX_BYTES
        )
        const { size } = await stat(path)
        return streamedResponse(request, path, size, contentType, stream())
      }
      const maxBytes =
        isSourceModule && !isDocument
          ? PLUGIN_SOURCE_MODULE_MAX_BYTES
          : PLUGIN_FRAME_CHECKED_MAX_BYTES
      let bytes: Buffer
      let sourcePath = relativePath
      if (digests === null) {
        bytes = await readContainedPluginArtifactBytes(plugin.rootDir, relativePath, maxBytes)
      } else {
        const { verifiedPath, fileReal } = await resolveVerifiedPluginArtifact(
          plugin.rootDir,
          digests,
          relativePath,
          maxBytes
        )
        bytes = await readBoundedFileBytes(fileReal, maxBytes)
        // Why per file: the tree check ran before this read; these must be the bytes it covered.
        if (!matchesVerifiedDigest(digests, verifiedPath, bytes)) {
          throw new Error('changed since the plugin tree was verified')
        }
        sourcePath = verifiedPath
      }
      if (isSourceModule && !isDocument) {
        const compile = dependencies.compileSourceModule ?? defaultSourceModuleCompiler
        const code = await compile({
          relativePath: sourcePath,
          bytes,
          exists: pluginFileExistsIn(plugin.rootDir, digests),
          resolveAlias: pluginAliasPathIn(plugin.rootDir, digests)
        })
        return bufferedResponse(request, contentType, Buffer.from(code, 'utf8'))
      }
      const body = contentType.startsWith('text/html')
        ? Buffer.from(
            buildPluginGuestShellHtml(
              isSourceModule
                ? pluginSourceModuleDocumentBody(relativePath)
                : bytes.toString('utf8'),
              documentSurface(plugin, relativePath),
              {
                theme: dependencies.currentTheme?.()
              }
            ),
            'utf8'
          )
        : bytes
      return bufferedResponse(request, contentType, body)
    } catch (error) {
      // A missing file is an ordinary 404; only refusals are worth the plugin's log.
      if (!isFileMissing(error)) {
        dependencies.log?.(
          plugin.pluginKey,
          `frame asset ${relativePath} rejected: ${errorMessage(error)}`
        )
      }
      return notFound()
    }
  }
  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405 })
    }
    const asset = classify(request)
    if (!asset) {
      return notFound()
    }
    const admission = await admit(asset.streamed)
    if ('refused' in admission) {
      if (admission.firstInBurst) {
        dependencies.log?.(
          asset.pluginKey,
          `frame asset ${asset.relativePath} busy: ${admission.refused}`
        )
      }
      return busy()
    }
    // A streamed body releases its slot when it ends; everything else is done once answered.
    let streaming = false
    try {
      const approved =
        dependencies.stillApproved && dependencies.findApprovedPluginByFrameKey(sessionFrameKey)
      const response = await serve(request, asset, () => {
        streaming = true
        return admission.release
      })
      if (approved && dependencies.stillApproved?.(approved) === false) {
        await response.body?.cancel()
        return notFound()
      }
      return response
    } finally {
      if (!streaming) {
        admission.release()
      }
    }
  }
}

/** `__orca/*`: only files Orca ships, never the plugin's own files under that name. */
async function readOrcaFile(
  dependencies: PluginFrameProtocolDependencies,
  plugin: ValidDiscoveredPlugin,
  segments: readonly string[],
  url: string
): Promise<{ contentType: string; bytes: Uint8Array } | null> {
  const file = segments.length === 2 ? segments[1] : null
  if (file === PLUGIN_DECLARATIVE_RUNTIME_FILE) {
    const bytes = await dependencies.readDeclarativeRuntime?.().catch(() => null)
    return bytes ? { contentType: pluginFrameContentType(file), bytes } : null
  }
  if (file !== PLUGIN_DECLARATIVE_HOST_FILE) {
    return null
  }
  // Why from the manifest: the page imports a declared declarative entry, never a caller's path.
  const entry = new URL(url).searchParams.get('entry')
  const declared = plugin.manifest.contributes.panels.some(
    (panel) => panel.ui === 'components' && panel.entry === entry
  )
  if (!entry || !declared) {
    return null
  }
  const html = buildPluginGuestShellHtml(buildPluginDeclarativeHostBody(entry), 'panel', {
    declarative: true,
    theme: dependencies.currentTheme?.()
  })
  return { contentType: pluginFrameContentType(file), bytes: Buffer.from(html, 'utf8') }
}

function isNavigationRequest(request: Request): boolean {
  const destination = request.headers.get('sec-fetch-dest')
  return (
    request.headers.get('sec-fetch-mode') === 'navigate' ||
    destination === 'document' ||
    destination === 'iframe'
  )
}
