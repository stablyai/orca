import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '../../../shared/errors/error-message'
import { UNTRANSLATED_GIT_OUTPUT_ENV } from '../../../shared/git/commands/git-output-locale'
import { parseGitRepositoryIdentity } from '../../../shared/plugins/catalog/plugin-marketplace'
import {
  pluginCatalogReleaseEntry,
  pluginCatalogReleaseError,
  pluginCatalogReleaseSchema
} from '../../../shared/plugins/catalog/plugin-catalog-release'
import { catalogImagesFromManifest } from '../../../shared/plugins/images/plugin-manifest-catalog-images'
import { parsePluginFileText } from '../../../shared/plugins/installation/plugin-file-validation'
import { isPluginRepositoryPath } from '../../../shared/plugins/installation/plugin-path-safety'
import {
  PLUGIN_MANIFEST_FILENAME,
  parsePluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import { validatePluginInstallTree } from '../artifacts/plugin-artifact-validation'
import { pluginComposerImageErrors } from '../media/plugin-composer-image-validation'
import {
  materializePluginGitTree,
  type PluginGitBytesRunner
} from '../installation/plugin-git-tree'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import {
  readPluginManifestFileText,
  readPluginManifestText
} from '../artifacts/plugin-manifest-file'
import { formatPluginSchemaIssues } from '../../../shared/plugins/manifest/plugin-schema-issues'

const GIT_QUERY_TIMEOUT_MS = 30_000
const GIT_QUERY_MAX_BYTES = 1024 * 1024

type PluginCatalogRelease = NonNullable<ReturnType<typeof pluginCatalogReleaseEntry>>

export type PluginCatalogReleaseReport = {
  /** The `releases` entry for HEAD; absent when HEAD is not an installable catalog release. */
  entry?: PluginCatalogRelease
  /** The plugin's directory in its repository, for the catalog `source.path`; absent at the root. */
  sourcePath?: string
  /** Why there is no entry, or that uncommitted changes are left out of it. */
  note?: string
  /** Git failed for a reason other than a missing repository or commit, so the CLI asks the
   *  author to fix Git rather than commit. */
  gitError?: string
  /** The `origin` owner Orca lists the plugin under differs from the declared publisher. */
  ownerWarning?: string
}

/** Git ran and exited non-zero, so its stderr is an answer; spawn failures and timeouts are not. */
class GitExitError extends Error {}

const runGitBytes: PluginGitBytesRunner = async (args, options) => {
  const failure = (detail: string) => `git ${args[0]} failed: ${detail}`
  const result = await runProcess({
    program: 'git',
    args,
    cwd: options.cwd,
    // Why: `status` would otherwise take the index lock the author's own Git may hold, and the
    // not-a-repository check reads Git's English message.
    env: { ...process.env, ...UNTRANSLATED_GIT_OUTPUT_ENV, GIT_OPTIONAL_LOCKS: '0' },
    timeoutMs: options.timeoutMs,
    maxOutputBytes: options.maxBytes,
    killOnOutputLimit: true,
    captureStdoutAsBytes: true,
    ...(options.stdin !== undefined ? { input: options.stdin } : {})
  }).catch((error: unknown) => {
    throw new Error(failure(errorMessage(error)))
  })
  if (result.timedOut || result.outputTruncated) {
    throw new Error(failure(result.timedOut ? 'timed out' : 'output too large'))
  }
  if (result.code !== 0) {
    const message = failure(result.stderr.trim().split('\n')[0] || `exit ${result.code}`)
    throw result.code === null ? new Error(message) : new GitExitError(message)
  }
  return result.stdoutBytes ?? Buffer.alloc(0)
}

async function gitText(cwd: string, args: string[]): Promise<string> {
  const bytes = await runGitBytes(args, {
    cwd,
    timeoutMs: GIT_QUERY_TIMEOUT_MS,
    maxBytes: GIT_QUERY_MAX_BYTES
  })
  return bytes.toString('utf8').trim()
}

async function readTreeFile(file: string, maxBytes: number): Promise<Buffer | null> {
  const info = await stat(file).catch(() => null)
  return info?.isFile() && info.size <= maxBytes ? readFile(file) : null
}

async function committedReleaseEntry(
  pluginDir: string,
  commit: string,
  sourcePath: string | undefined
): Promise<{ entry: PluginCatalogRelease } | { note: string }> {
  const tree = await mkdtemp(join(tmpdir(), 'orca-plugin-release-'))
  try {
    try {
      await materializePluginGitTree({
        repository: pluginDir,
        commit,
        destination: tree,
        ...(sourcePath ? { path: sourcePath } : {}),
        git: runGitBytes
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      return { note: `no catalog release entry: HEAD has no installable plugin here (${detail})` }
    }
    // Why: the tree is a deleted temp copy, so its paths only confuse the author.
    const withoutTree = (message: string) => message.replaceAll(`${tree}${sep}`, '')
    const hashed = await hashPluginTree(tree)
    let rawManifest: unknown
    let encodingErrors: string[]
    try {
      // Why strict: catalog CI and older Orca reject a BOM the tolerant runtime reader strips.
      ;({ raw: rawManifest, errors: encodingErrors } = parsePluginFileText(
        await readPluginManifestFileText(tree)
      ))
    } catch (error) {
      const detail = withoutTree(error instanceof Error ? error.message : String(error))
      return {
        note: `no catalog release entry: HEAD has no valid ${PLUGIN_MANIFEST_FILENAME} (${detail})`
      }
    }
    const parsed = parsePluginManifest(rawManifest)
    const notInstallable = (reason: string) => ({
      note: `no catalog release entry: committed plugin is not installable (${reason})`
    })
    if (encodingErrors.length > 0) {
      return notInstallable(encodingErrors.join('; '))
    }
    if (!hashed.ok) {
      return notInstallable(hashed.error)
    }
    if (!parsed.ok) {
      return notInstallable(parsed.error)
    }
    // Why: install refuses a commit whose declared files are missing, e.g. a manifest committed alone.
    const files = await validatePluginInstallTree(tree, parsed.manifest)
    if (!files.ok) {
      return notInstallable(withoutTree(files.error))
    }
    const artErrors = await pluginComposerImageErrors(tree, parsed.manifest, 'commit')
    if (artErrors.length) {
      return { note: `no catalog release entry: ${withoutTree(artErrors.join('; '))}` }
    }
    const release = pluginCatalogReleaseEntry(parsed.manifest, {
      commit,
      contentHash: hashed.hash
    })
    if (!release) {
      return notInstallable('catalogs need manifest format 2')
    }
    // Why here: a new release entry must carry the manifest's images, or listings lose their covers.
    const images = await catalogImagesFromManifest({
      manifest: rawManifest,
      prefix: sourcePath,
      read: (repositoryPath, maxBytes) =>
        readTreeFile(
          join(tree, ...repositoryPath.slice(sourcePath ? sourcePath.length + 1 : 0).split('/')),
          maxBytes
        ),
      sha256: (bytes) => createHash('sha256').update(bytes).digest('hex')
    })
    const entry = images ? { ...release, images } : release
    // Why: install compares the entry as a catalog parses it, which can drop or reject fields.
    const listed = pluginCatalogReleaseSchema.safeParse(entry)
    if (!listed.success) {
      return notInstallable(
        `a catalog cannot list it: ${formatPluginSchemaIssues(listed.error.issues, entry)}`
      )
    }
    const listedError = pluginCatalogReleaseError({
      release: listed.data,
      manifest: parsed.manifest,
      resolvedCommit: commit,
      contentHash: hashed.hash
    })
    return listedError
      ? notInstallable(`a catalog would list it differently: ${listedError}`)
      : { entry }
  } finally {
    await rm(tree, { recursive: true, force: true })
  }
}

// Why a warning: Orca derives the publisher from the owner; older Orca refuses a declared one that differs.
async function publisherOwnerWarning(pluginDir: string): Promise<string | undefined> {
  const remote = await gitText(pluginDir, ['remote', 'get-url', 'origin']).catch(() => '')
  const owner = parseGitRepositoryIdentity(remote)?.owner?.toLowerCase()
  const manifest: unknown = await readPluginManifestText(pluginDir)
    .then((text) => JSON.parse(text))
    .catch(() => null)
  const publisher =
    manifest && typeof manifest === 'object' && 'publisher' in manifest
      ? manifest.publisher
      : undefined
  return owner && typeof publisher === 'string' && owner !== publisher.toLowerCase()
    ? `Orca lists this plugin under the repository owner "${owner}", and older Orca refuses it because publisher is "${publisher}"; remove publisher or set it to "${owner}"`
    : undefined
}

function gitErrorReport(error: unknown): { note: string; gitError: string } {
  const gitError = errorMessage(error)
  return { note: `no catalog release entry: ${gitError}`, gitError }
}

/** The catalog release entry for the committed HEAD of the repository holding `pluginDir`,
 *  hashed from the commit's blobs exactly as install does. Offline; never runs plugin code. */
export async function pluginCatalogReleaseForHead(
  pluginDir: string
): Promise<PluginCatalogReleaseReport> {
  // Why --show-prefix: it is the plugin's directory in the repository, always with `/`.
  let prefix: string
  try {
    prefix = await gitText(pluginDir, ['rev-parse', '--show-prefix'])
  } catch (error) {
    return error instanceof GitExitError && /not a git repository/i.test(error.message)
      ? { note: 'no catalog release entry: the plugin is not in a Git repository' }
      : gitErrorReport(error)
  }
  const sourcePath = prefix.replace(/\/$/, '') || undefined
  if (sourcePath !== undefined && !isPluginRepositoryPath(sourcePath)) {
    return { note: `no catalog release entry: ${sourcePath} cannot be a catalog source path` }
  }
  const ownerWarning = await publisherOwnerWarning(pluginDir)
  const withWarning = ownerWarning ? { ownerWarning } : {}
  let commit = ''
  try {
    commit = await gitText(pluginDir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  } catch (error) {
    if (!(error instanceof GitExitError)) {
      return { ...(sourcePath ? { sourcePath } : {}), ...gitErrorReport(error), ...withWarning }
    }
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    return {
      ...(sourcePath ? { sourcePath } : {}),
      note: 'no catalog release entry: HEAD is not a SHA-1 commit; commit the plugin first',
      ...withWarning
    }
  }
  const dirty = (await gitText(pluginDir, ['status', '--porcelain', '--', '.'])) !== ''
  const result = await committedReleaseEntry(pluginDir, commit, sourcePath)
  return {
    ...result,
    ...(sourcePath ? { sourcePath } : {}),
    ...(dirty && 'entry' in result
      ? { note: 'uncommitted changes are not in this release; commit them first' }
      : {}),
    ...withWarning
  }
}
