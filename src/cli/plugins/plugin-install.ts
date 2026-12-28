import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printPluginResult, requirePluginPathArg } from './plugin-cli-output'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  failedUpdatesOf,
  nextStepsOf,
  perPluginFailureCommands,
  type UpdateFailure
} from './plugin-approval-rerun'
import { isQualifiedPluginKey } from '#shared/plugins/frames/plugin-tab-key'
import { PLUGIN_MANIFEST_FILENAME } from '#shared/plugins/manifest/plugin-manifest'
import { parsePluginGitInstallInput } from '#shared/plugins/installation/plugin-git-install-input'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import {
  pluginInstallSourceLines,
  type PluginInstallSourceInfo
} from '#shared/plugins/installation/plugin-install-source-info'
import {
  callPlugins,
  formatPluginRow,
  requirePluginKey,
  resolveHostPluginPath,
  stringFlag
} from './plugin-runtime'

// Why long: a first install may resolve, download and verify a repository twice over a slow link.
const INSTALL_TIMEOUT = { timeoutMs: 10 * 60_000 }

type InstallSpec =
  | { kind: 'catalog'; pluginKey: string; catalog?: string }
  | { kind: 'git'; input: string }
  | { kind: 'local-path'; path: string }

type InstallResult = {
  pluginKey: string
  version: string
  previousVersion: string | null
  approval: string
  source: PluginInstallSourceInfo
  plugin?: PluginHostListEntry | null
}

type UpdateResult =
  | ({ status: 'updated' } & InstallResult)
  | { status: 'up-to-date' | 'pinned'; pluginKey: string; version: string; reason: string }

type CatalogEntry = {
  id: string
  url: string
  ref: string
  name: string | null
  official: boolean
  stale: boolean
  error: string | null
}

const SHORTHAND_WITH_REF = /^([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)@([^@\s]+)$/

function looksLikePath(value: string): boolean {
  return (
    value.startsWith('.') ||
    isAbsolute(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('\\\\')
  )
}

/** Sorts what the caller typed into a catalog id, a Git source or a folder on the Orca host. */
export function classifyPluginInstallSource(ctx: HandlerContext, value: string): InstallSpec {
  const ref = getPresentNonBlankStringFlag(ctx.flags, 'ref')
  const catalog = getPresentNonBlankStringFlag(ctx.flags, 'catalog')
  const localFolder =
    !ctx.client.isRemote && existsSync(join(resolve(ctx.cwd, value), PLUGIN_MANIFEST_FILENAME))
  if (looksLikePath(value) || localFolder) {
    const path = resolveHostPluginPath(ctx, value)
    if (ref || catalog) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--${ref ? 'ref' : 'catalog'} does not apply to the plugin folder ${path}; Orca installs the folder as it is.`
      )
    }
    return { kind: 'local-path', path }
  }
  if (!value.includes('/') && !value.includes(':') && isQualifiedPluginKey(value)) {
    if (ref) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--ref does not apply to a catalog id; the catalog picks the version. To pin one, install from owner/repo with --ref.'
      )
    }
    return { kind: 'catalog', pluginKey: value, ...(catalog ? { catalog } : {}) }
  }
  if (catalog) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--catalog only applies to a catalog id such as acme.dusk.'
    )
  }
  // Why `@` only for owner/repo: in an SSH URL `@` already separates the user from the host.
  const shorthand = SHORTHAND_WITH_REF.exec(value)
  const input = shorthand ? `${shorthand[1]}#${shorthand[2]}` : value
  // Why parse: a release, tag or tree page URL already names a version, and that one would win.
  if (ref) {
    const parsed = parsePluginGitInstallInput(input)
    if (input.includes('#') || (parsed.ok && parsed.ref)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the version once: either @ref/#ref, a page URL, or --ref.'
      )
    }
  }
  return { kind: 'git', input: ref ? `${input}#${ref}` : input }
}

// PluginCliInstallApproval has 6 known values: content-only, approve-flag, already-approved
// (PluginCliApprovalOutcome), kept, not-approved and dev-shadowed. Kept as Record<string, string>
// because src/cli cannot type-import main types into tsconfig.cli; Object.hasOwn guards unknowns.
const APPROVAL_TEXT: Record<string, string> = {
  'content-only': 'content only, no approval needed',
  'approve-flag': 'approved with --approve',
  'already-approved': 'already approved',
  kept: 'it asks for nothing new, so it kept its approval',
  'not-approved': 'it was not enabled before, so it still is not',
  'dev-shadowed': 'the development folder still overrides the installed copy'
}

function approvalText(approval: string): string {
  const text = Object.hasOwn(APPROVAL_TEXT, approval) ? APPROVAL_TEXT[approval] : undefined
  return text ?? `approval state unknown (${approval})`
}

function formatInstall(result: InstallResult, verb: string): string {
  const from =
    result.previousVersion && result.previousVersion !== result.version
      ? ` (was ${result.previousVersion})`
      : ''
  return [
    `${verb} ${result.pluginKey} ${result.version}${from}: ${approvalText(result.approval)}.`,
    ...pluginInstallSourceLines(result.source),
    result.plugin ? formatPluginRow(result.plugin) : ''
  ]
    .filter(Boolean)
    .join('\n')
}

function formatUpdate(result: UpdateResult): string {
  return result.status === 'updated'
    ? formatInstall(result, 'Updated')
    : `${result.pluginKey} ${result.version} is ${result.status}: ${result.reason}`
}

function formatFailedUpdates(failed: UpdateFailure[]): string[] {
  return [
    `${failed.length} plugin update(s) failed:`,
    ...failed.map(
      (failure) => `- ${failure.pluginKey}: ${failure.message.replaceAll('\n', '\n  ')}`
    )
  ]
}

/** Why here and not on the host: it reads the `failed` list every host version returns. */
function withFailedUpdates(ctx: HandlerContext, error: unknown): unknown {
  if (!(error instanceof RuntimeClientError) || error.code !== 'approval_required') {
    return error
  }
  const failed = failedUpdatesOf(error.data)
  if (failed.length === 0) {
    return error
  }
  return new RuntimeClientError(
    error.code,
    [error.message, ...formatFailedUpdates(failed)].join('\n'),
    {
      ...(typeof error.data === 'object' ? error.data : {}),
      nextSteps: [...perPluginFailureCommands(ctx, failed), ...nextStepsOf(error.data)]
    }
  )
}

async function updateAll(ctx: HandlerContext): Promise<void> {
  const result = await callPlugins<{ updates: UpdateResult[]; failed: UpdateFailure[] }>(
    ctx,
    'plugins.update',
    { all: true },
    INSTALL_TIMEOUT
  ).catch((error: unknown) => {
    throw withFailedUpdates(ctx, error)
  })
  const rows = result.updates.map(formatUpdate)
  const { failed } = result
  if (failed.length > 0) {
    // Why throw after the batch: updates that installed stay installed, but the run failed.
    throw new RuntimeClientError(
      'plugin_install_failed',
      [...rows, ...formatFailedUpdates(failed)].join('\n'),
      { ...result, nextSteps: perPluginFailureCommands(ctx, failed) }
    )
  }
  printPluginResult(ctx, result, rows.length === 0 ? 'No installed plugins.' : rows.join('\n'))
}

function formatCatalog(entry: CatalogEntry): string {
  const tags = [entry.official ? 'official' : null, entry.stale ? 'stale' : null]
  return `${entry.id}  ${entry.name ?? '(not fetched)'}  ${entry.url} (${entry.ref})${tags.some(Boolean) ? `  ${tags.filter(Boolean).join(', ')}` : ''}${entry.error ? `\n  ${entry.error}` : ''}`
}

export const PLUGIN_INSTALL_HANDLERS: Record<string, CommandHandler> = {
  'plugin install': async (ctx) => {
    const source = classifyPluginInstallSource(ctx, requirePluginPathArg(ctx, 'source').trim())
    const result = await callPlugins<InstallResult>(
      ctx,
      'plugins.install',
      { source, approvalFingerprint: stringFlag(ctx, 'approve') },
      INSTALL_TIMEOUT
    )
    printPluginResult(ctx, result, formatInstall(result, 'Installed'))
  },
  'plugin update': async (ctx) => {
    const all = ctx.flags.get('all') === true
    if (all === (stringFlag(ctx, 'plugin') !== undefined)) {
      throw new RuntimeClientError('invalid_argument', 'Pass a plugin key or --all, not both.')
    }
    if (all) {
      await updateAll(ctx)
      return
    }
    const result = await callPlugins<UpdateResult>(
      ctx,
      'plugins.update',
      { pluginKey: requirePluginKey(ctx), approvalFingerprint: stringFlag(ctx, 'approve') },
      INSTALL_TIMEOUT
    )
    printPluginResult(ctx, result, formatUpdate(result))
  },
  'plugin uninstall': async (ctx) => {
    const result = await callPlugins<{ pluginKey: string }>(ctx, 'plugins.uninstall', {
      pluginKey: requirePluginKey(ctx)
    })
    printPluginResult(
      ctx,
      result,
      `Uninstalled ${result.pluginKey} and deleted its saved data (plugins-data/${result.pluginKey}).`
    )
  },
  'plugin catalog list': async (ctx) => {
    const catalogs = await callPlugins<CatalogEntry[]>(ctx, 'plugins.catalogList')
    printPluginResult(
      ctx,
      { catalogs },
      catalogs.length === 0 ? 'No catalogs.' : catalogs.map(formatCatalog).join('\n')
    )
  },
  'plugin catalog add': async (ctx) => {
    const result = await callPlugins<{ added: boolean; catalog: CatalogEntry }>(
      ctx,
      'plugins.catalogAdd',
      {
        input: requirePluginPathArg(ctx, 'source').trim(),
        ref: getPresentNonBlankStringFlag(ctx.flags, 'ref'),
        approvalFingerprint: stringFlag(ctx, 'approve')
      },
      INSTALL_TIMEOUT
    )
    printPluginResult(
      ctx,
      result,
      `${result.added ? 'Added' : 'Refreshed'} catalog ${formatCatalog(result.catalog)}`
    )
  },
  'plugin catalog rm': async (ctx) => {
    const result = await callPlugins<{ removed: CatalogEntry }>(ctx, 'plugins.catalogRemove', {
      catalog: requirePluginPathArg(ctx, 'catalog').trim()
    })
    printPluginResult(ctx, result, `Removed catalog ${formatCatalog(result.removed)}`)
  }
}
