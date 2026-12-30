import type { CommandHandler } from '../../dispatch/dispatch'
import { getPresentNonBlankRepeatedStringFlag, getPresentStringFlag } from '../../arguments/flags'
import { createPluginFromTemplate, PluginCreateError } from './plugin-create'
import {
  inspectPluginFolder,
  validatePluginTarget,
  type PluginInspection,
  type PluginValidationReport
} from './plugin-folder-validation'
import { isPluginTemplateName, PLUGIN_TEMPLATE_NAMES } from './plugin-template-names'
import { formatPluginReleaseEntry, pluginReleaseEntryForFolder } from './plugin-release-entry'
import {
  printPluginResult,
  requirePluginPathArg,
  resolveLocalPluginPath
} from '../plugin-cli-output'
import { writePluginTypeFiles } from './plugin-type-files'
import { findPluginTestFiles, runPluginTests } from './plugin-test-runner'
import { checkPluginPanels, formatPluginPanelCheck } from './plugin-panel-check'
import { checkPluginEditors, formatPluginEditorCheck } from './plugin-editor-check'
import { RuntimeClientError } from '../../runtime/connection/types'
import { PLUGIN_INVALID_CODE } from '../../../shared/plugins/approval/plugin-cli-approval'
import { errorMessage } from '../../../shared/errors/error-message'
import { formatPluginGrantLines } from '../plugin-grant-lines'
import { resolveInvokedCliCommand } from '../../orchestration/recovery/runtime-compatibility'

function optionalString(flags: Map<string, string | boolean>, name: string): string | undefined {
  const value = flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function formatGrants(report: PluginValidationReport): string[] {
  const plugin = report.plugin
  if (!plugin) {
    return []
  }
  return [
    ...formatPluginGrantLines(plugin),
    plugin.needsApproval
      ? '  Loading or enabling it needs --approve <fingerprint>; Orca prints the fingerprint.'
      : '  Content only: loads without approval.'
  ]
}

function invalidError(report: PluginValidationReport): RuntimeClientError {
  return new RuntimeClientError(
    PLUGIN_INVALID_CODE,
    [
      `${report.file} is not a valid plugin file:`,
      ...report.errors.map((error) => `- ${error}`)
    ].join('\n'),
    {
      ...report,
      nextSteps: ['Fix the listed problems, then run `orca plugin validate` again.']
    }
  )
}

async function readTarget<T extends PluginValidationReport>(
  read: (path: string) => Promise<T>,
  path: string
): Promise<T> {
  try {
    return await read(path)
  } catch (error) {
    throw new RuntimeClientError('invalid_argument', errorMessage(error))
  }
}

function formatInspection(report: PluginInspection): string {
  return [
    ...formatGrants(report),
    ...(report.contentHash
      ? [
          `Content hash: ${report.contentHash} (${report.fileCount} ${report.fileCount === 1 ? 'file' : 'files'}, ${report.totalBytes} bytes)`
        ]
      : [])
  ].join('\n')
}

export const PLUGIN_AUTHORING_HANDLERS: Record<string, CommandHandler> = {
  'plugin create': async (ctx) => {
    const dir = resolveLocalPluginPath(ctx, requirePluginPathArg(ctx, 'dir'), 'create')
    const template = optionalString(ctx.flags, 'template')
    if (!template || !isPluginTemplateName(template)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--template must be one of: ${PLUGIN_TEMPLATE_NAMES.join(', ')}`,
        { templates: [...PLUGIN_TEMPLATE_NAMES] }
      )
    }
    let created
    try {
      created = await createPluginFromTemplate({
        dir,
        template,
        publisher: optionalString(ctx.flags, 'publisher'),
        id: optionalString(ctx.flags, 'id'),
        name: optionalString(ctx.flags, 'name')
      })
    } catch (error) {
      if (error instanceof PluginCreateError) {
        throw new RuntimeClientError('invalid_argument', error.message)
      }
      throw error
    }
    const report = await validatePluginTarget(created.path)
    printPluginResult(
      ctx,
      { ...created, validation: report },
      [
        `Created ${created.pluginKey} from the ${template} template in ${created.path}`,
        ...created.files.map((file) => `  ${file}`),
        ...(created.typeFiles.length > 0
          ? [`  ${created.typeFiles.join(', ')} (generated typings, ignored by Git)`]
          : []),
        ...formatGrants(report),
        `Next: ${resolveInvokedCliCommand()} plugin dev load <dir>`
      ].join('\n')
    )
  },
  'plugin types': async (ctx) => {
    const dir = resolveLocalPluginPath(ctx, requirePluginPathArg(ctx, 'dir'), 'types')
    let files: string[]
    try {
      files = await writePluginTypeFiles(dir)
    } catch (error) {
      throw new RuntimeClientError(
        'invalid_argument',
        `cannot write typings into ${dir}: ${errorMessage(error)}`
      )
    }
    printPluginResult(
      ctx,
      { path: dir, files },
      [
        `Wrote Orca plugin typings into ${dir}:`,
        ...files.map((file) => `  ${file}`),
        'Extend them from tsconfig.json: { "extends": "./.orca/types/tsconfig.json" }'
      ].join('\n')
    )
  },
  'plugin test': async (ctx) => {
    const dir = resolveLocalPluginPath(ctx, optionalString(ctx.flags, 'dir') ?? '.', 'test')
    const files = await findPluginTestFiles(dir).catch((error: unknown) => {
      throw new RuntimeClientError('invalid_argument', `cannot read ${dir}: ${errorMessage(error)}`)
    })
    if (files.length === 0) {
      throw new RuntimeClientError('invalid_argument', `No *.test.ts(x) files under ${dir}.`, {
        nextSteps: [
          'Add one next to the panel, e.g. src/panel.test.tsx; see `orca plugin create --template components`.'
        ]
      })
    }
    const result = await runPluginTests({
      dir,
      files,
      quietStdout: ctx.json,
      fileFilter: getPresentNonBlankRepeatedStringFlag(ctx.flags, 'file'),
      namePattern: getPresentStringFlag(ctx.flags, 'name')
    })
    if (result.code !== 0) {
      throw new RuntimeClientError(
        'plugin_tests_failed',
        result.summary?.selected === 0
          ? 'No runnable tests matched the plugin test filters.'
          : `Plugin tests failed (${result.runner} exited with ${result.code}).`,
        result
      )
    }
    printPluginResult(
      ctx,
      result,
      result.summary
        ? `${result.summary.selected} test(s) selected, ${result.summary.skipped} skipped (${result.runner}).`
        : `${files.length} test file(s) passed (${result.runner}).`
    )
  },
  'plugin check': async (ctx) => {
    const dir = resolveLocalPluginPath(ctx, optionalString(ctx.flags, 'dir') ?? '.', 'check')
    const report = await readTarget(validatePluginTarget, dir)
    if (report.kind !== 'plugin') {
      throw new RuntimeClientError(
        'invalid_argument',
        `${report.file} is a catalog; pass the plugin folder.`
      )
    }
    if (!report.valid) {
      throw invalidError(report)
    }
    const [panels, editors] = await Promise.all([
      checkPluginPanels(report.path),
      checkPluginEditors(report.path)
    ])
    const failed = [...panels, ...editors].some((check) => check.issues.length > 0)
    const text = [
      `${report.file}: ok`,
      ...panels.flatMap(formatPluginPanelCheck),
      ...editors.flatMap(formatPluginEditorCheck),
      ...(panels.length === 0 && editors.length === 0
        ? ['No components panels or custom editors to check.']
        : [])
    ].join('\n')
    if (failed) {
      throw new RuntimeClientError('plugin_check_failed', text, { ...report, panels, editors })
    }
    printPluginResult(ctx, { ...report, panels, editors }, text)
  },
  'plugin validate': async (ctx) => {
    const path = resolveLocalPluginPath(ctx, requirePluginPathArg(ctx, 'path'), 'validate')
    const report = await readTarget(validatePluginTarget, path)
    if (!report.valid) {
      throw invalidError(report)
    }
    printPluginResult(
      ctx,
      report,
      [
        `${report.file}: ok`,
        ...(report.warnings ?? []).map((warning) => `warning: ${warning}`),
        ...formatGrants(report)
      ].join('\n')
    )
  },
  'plugin inspect': async (ctx) => {
    const path = resolveLocalPluginPath(ctx, requirePluginPathArg(ctx, 'path'), 'inspect')
    const report = await readTarget(inspectPluginFolder, path)
    if (!report.valid) {
      throw invalidError(report)
    }
    printPluginResult(ctx, report, formatInspection(report))
  },
  'plugin release-entry': async (ctx) => {
    const path = resolveLocalPluginPath(ctx, requirePluginPathArg(ctx, 'path'), 'release-entry')
    const report = await readTarget(validatePluginTarget, path)
    if (report.kind !== 'plugin') {
      throw new RuntimeClientError(
        'invalid_argument',
        `${report.file} is a catalog; pass the plugin folder.`
      )
    }
    if (!report.valid) {
      throw invalidError(report)
    }
    const result = await pluginReleaseEntryForFolder(report)
    if (!result.entry) {
      // Why not plugin_invalid: the files are valid; HEAD or the repository is what is missing.
      throw new RuntimeClientError('invalid_argument', result.note ?? 'no catalog release entry', {
        ...result,
        nextSteps: [
          result.gitError
            ? 'Make sure Git can run here and read the repository, then run this again.'
            : 'Commit the plugin in a Git repository, then run this again.'
        ]
      })
    }
    printPluginResult(ctx, result, formatPluginReleaseEntry(result))
  }
}
