import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  PluginEditorCheckIssue,
  PluginEditorCheckIssueCode,
  PluginEditorStaticCheck
} from '../../../main/plugins/testing/plugin-editor-static-check'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { pluginTestingFiles } from './plugin-test-runner'

declare const __ORCA_BUN_AOT__: boolean | undefined

export type PluginEditorCheck = {
  editor: string
  entry: string
  /** Plugin-relative files the entry loads, itself included. */
  files: string[]
  issues: PluginEditorCheckIssue[]
  /** `editor_eval`: likely refused by the frame, but found by a scan that can misread code. */
  warnings: PluginEditorCheckIssue[]
}

type EditorCheckModule = {
  checkPluginEditorEntry: (dir: string, entry: string) => Promise<PluginEditorStaticCheck>
}

const MISSING_CHECK_ERROR = 'this Orca build has no custom editor check'
const RESULT_PREFIX = '__ORCA_EDITOR_CHECK_RESULT__:'
const EDITOR_CHECK_TIMEOUT_MS = 60_000
const EDITOR_CHECK_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const EDITOR_CHECK_SCRIPT = [
  'const loaded = await import(process.env.ORCA_EDITOR_CHECK_HOOKS);',
  'const check = loaded.checkPluginEditorEntry;',
  `if (typeof check !== 'function') { process.stderr.write(${JSON.stringify(`${MISSING_CHECK_ERROR}\n`)}); process.exitCode = 2; } else {`,
  '  const dir = process.env.ORCA_EDITOR_CHECK_DIR;',
  '  const editors = JSON.parse(process.env.ORCA_EDITOR_CHECK_EDITORS);',
  '  const checks = [];',
  '  for (const editor of editors) { checks.push({ editor: editor.id, entry: editor.entry, ...(await check(dir, editor.entry)) }); }',
  `  process.stdout.write(${JSON.stringify(`\n${RESULT_PREFIX}`)} + JSON.stringify(checks) + '\\n');`,
  '}'
].join('\n')

const EDITOR_ISSUE_CODES: Record<PluginEditorCheckIssueCode, true> = {
  editor_syntax: true,
  editor_missing_file: true,
  editor_import: true,
  editor_eval: true,
  editor_too_large: true
}

function isEditorIssueCode(value: unknown): value is PluginEditorCheckIssueCode {
  return typeof value === 'string' && Object.hasOwn(EDITOR_ISSUE_CODES, value)
}

function parseEditorIssues(value: unknown): PluginEditorCheckIssue[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const issues: PluginEditorCheckIssue[] = []
  for (const item of value) {
    if (
      !isPlainRecord(item) ||
      !isEditorIssueCode(item.code) ||
      typeof item.message !== 'string' ||
      typeof item.location !== 'string'
    ) {
      return null
    }
    issues.push({ code: item.code, message: item.message, location: item.location })
  }
  return issues
}

function parseEditorChecks(raw: unknown): PluginEditorCheck[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const checks: PluginEditorCheck[] = []
  for (const item of raw) {
    if (
      !isPlainRecord(item) ||
      typeof item.editor !== 'string' ||
      typeof item.entry !== 'string' ||
      !Array.isArray(item.files) ||
      !item.files.every((file): file is string => typeof file === 'string')
    ) {
      return null
    }
    const issues = parseEditorIssues(item.issues)
    const warnings = parseEditorIssues(item.warnings)
    if (!issues || !warnings) {
      return null
    }
    checks.push({ editor: item.editor, entry: item.entry, files: item.files, issues, warnings })
  }
  return checks
}

/** Run the disk-shipped `orca-test-hooks.mjs` editor check in Node when this CLI is a Bun AOT binary. */
async function runPluginEditorCheckInNode(
  dir: string,
  editors: readonly { id: string; entry: string }[],
  hooksPath: string
): Promise<PluginEditorCheck[]> {
  const resolvedDir = resolve(dir)
  // Keep child-process helpers lazy so `orca --version` / `--help` never eagerly evaluate them.
  const [{ runProcess }, { createPluginChildEnv }, { selectPluginTestNode }] = await Promise.all([
    import('@orca/process-host'),
    import('./plugin-child-env.js'),
    import('./plugin-test-node.js')
  ])
  const node = await selectPluginTestNode()
  const child = await createPluginChildEnv({ ...process.env, ...node.env })
  try {
    const result = await runProcess({
      program: node.program,
      args: ['--input-type=module', '-e', EDITOR_CHECK_SCRIPT],
      cwd: resolvedDir,
      env: {
        ...child.env,
        ORCA_EDITOR_CHECK_HOOKS: pathToFileURL(hooksPath).href,
        ORCA_EDITOR_CHECK_DIR: resolvedDir,
        ORCA_EDITOR_CHECK_EDITORS: JSON.stringify(
          editors.map((editor) => ({ id: editor.id, entry: editor.entry }))
        )
      },
      timeoutMs: EDITOR_CHECK_TIMEOUT_MS,
      maxOutputBytes: EDITOR_CHECK_MAX_OUTPUT_BYTES,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    if (result.timedOut) {
      throw new Error(`Plugin editor check timed out after ${EDITOR_CHECK_TIMEOUT_MS}ms`)
    }
    if (result.code === 2 && result.stderr.includes(MISSING_CHECK_ERROR)) {
      throw new Error(MISSING_CHECK_ERROR)
    }
    if (result.code !== 0) {
      throw new Error(
        result.stderr.trim() || `Plugin editor check exited with code ${String(result.code)}`
      )
    }
    if (result.outputTruncated) {
      throw new Error('Plugin editor check output exceeded the maximum buffer size')
    }
    const lines = result.stdout.split(/\r?\n/)
    let payload: string | null = null
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i]!.startsWith(RESULT_PREFIX)) {
        payload = lines[i]!.slice(RESULT_PREFIX.length)
        break
      }
    }
    if (payload === null) {
      throw new Error('Plugin editor check returned no result payload')
    }
    let decoded: unknown
    try {
      decoded = JSON.parse(payload)
    } catch {
      throw new Error('Plugin editor check returned malformed JSON output')
    }
    const checks = parseEditorChecks(decoded)
    if (!checks) {
      throw new Error('Plugin editor check returned an unexpected result shape')
    }
    return checks
  } finally {
    await child.cleanup()
  }
}

/** Every custom editor's files, transpiled and resolved as the frame loads them; runs no code. */
export async function checkPluginEditors(
  dir: string,
  appRoot?: string
): Promise<PluginEditorCheck[]> {
  const parsed = parsePluginManifest(
    JSON.parse(await readFile(join(dir, 'orca-plugin.json'), 'utf8'))
  )
  const editors = parsed.ok ? parsed.manifest.contributes.customEditors : []
  if (editors.length === 0) {
    return []
  }
  const hooksPath = pluginTestingFiles(appRoot).hooks
  // Standalone Bun AOT binaries cannot dynamically import external JS files from disk.
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return runPluginEditorCheckInNode(dir, editors, hooksPath)
  }
  // The check ships in the hooks bundle, which carries the frame's transpiler in plain Node.
  const loaded: Partial<EditorCheckModule> = await import(pathToFileURL(hooksPath).href)
  const check = loaded.checkPluginEditorEntry
  if (!check) {
    throw new Error(MISSING_CHECK_ERROR)
  }
  const checks: PluginEditorCheck[] = []
  for (const editor of editors) {
    checks.push({ editor: editor.id, entry: editor.entry, ...(await check(dir, editor.entry)) })
  }
  return checks
}

/** Lines for one editor: how many files it loads, or each issue at its plugin location. */
export function formatPluginEditorCheck(check: PluginEditorCheck): string[] {
  const head = `${check.editor} (${check.entry}): `
  const line = (issue: PluginEditorCheckIssue) =>
    `${issue.location}: ${issue.message} [${issue.code}]`
  const warnings = check.warnings.map((warning) => `  warning: ${line(warning)}`)
  if (check.issues.length === 0) {
    return [`${head}ok, ${check.files.length} file(s) load`, ...warnings]
  }
  return [`${head}failed`, ...check.issues.map((issue) => `  ${line(issue)}`), ...warnings]
}
