import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { pathInsidePluginRoot } from '../../../shared/plugins/artifacts/plugin-root-containment'
import type { PluginDeclarativeNode } from '../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeTree } from '../../../shared/plugins/declarative/plugin-declarative-tree'
import { normalizePluginManifestEntryPath } from '../../../shared/plugins/installation/plugin-path-safety'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { PLUGIN_PANEL_CHECK_SCRIPT } from './plugin-panel-check-script'
import { createPluginChildEnv } from './plugin-child-env'
import { selectPluginTestNode } from './plugin-test-node'
import { pluginTestingFiles } from './plugin-test-runner'

export type PluginPanelCheckIssue = {
  kind: 'plugin' | 'refused'
  message: string
  /** `file:line:column` inside the plugin, when the error's stack names one. */
  location?: string
}
export type PluginPanelCheck = {
  panel: string
  entry: string
  /** The `<entry>.check.ts` scenario this render used, when the panel has one. */
  scenario?: string
  /** Elements drawn on the first render; 0 when it never rendered. */
  elements: number
  /** What a person notices first, one line each (headings, callouts, empty states, table sizes). */
  summary: string[]
  /** The drawn tree as plain data (handlers as `[handler]`); `orca plugin check --json` only. */
  tree?: unknown
  /** With `drawnTree`: the validated tree exactly as Orca draws it, handlers as `{ $callback }`. */
  drawnTree?: PluginDeclarativeNode | null
  issues: PluginPanelCheckIssue[]
  warnings: string[]
}

const checkReportSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      panel: z.string(),
      entry: z.string(),
      scenario: z.string().optional(),
      elements: z.number(),
      summary: z.array(z.string()).default([]),
      tree: z.unknown().optional(),
      // Re-validated below; the child only hands back what the kit already validated.
      drawnTree: z.unknown().optional(),
      issues: z.array(
        z.object({
          kind: z.enum(['plugin', 'refused']),
          message: z.string(),
          stack: z.string().optional()
        })
      ),
      warnings: z.array(z.string())
    })
  )
)

/** The first stack frame inside the plugin folder, as `path:line:column`. */
export function pluginStackLocation(dir: string, stack: string | undefined): string | undefined {
  for (const match of stack?.matchAll(
    /(file:\/\/[^\s)]+|\/[^\s():]+|[A-Za-z]:\\[^\s():]+):(\d+):(\d+)/g
  ) ?? []) {
    const file = match[1].startsWith('file:') ? fileURLToPath(match[1]) : match[1]
    const path = pathInsidePluginRoot(dir, file)
    if (path !== null && !path.split(sep).includes('node_modules')) {
      return `${path.split(sep).join('/')}:${match[2]}:${match[3]}`
    }
  }
  return undefined
}

// `src/panel.tsx:4:7: Unexpected token`, as Orca's loaders word transpile and import errors.
const LOCATED_MESSAGE = /^([^\n:]+\.[a-z]+:\d+:\d+): ([\s\S]*)$/i

/** One issue per distinct problem, located from its message or else its first plugin frame. */
export function pluginPanelCheckIssues(
  dir: string,
  reported: readonly { kind: PluginPanelCheckIssue['kind']; message: string; stack?: string }[]
): PluginPanelCheckIssue[] {
  const issues = new Map<string, PluginPanelCheckIssue>()
  for (const { stack, ...issue } of reported) {
    const located = LOCATED_MESSAGE.exec(issue.message)
    const location = located?.[1] ?? pluginStackLocation(dir, stack)
    const message = located?.[2] ?? issue.message
    const key = JSON.stringify([issue.kind, location, message])
    if (!issues.has(key)) {
      issues.set(key, location ? { ...issue, message, location } : { ...issue, message })
    }
  }
  return [...issues.values()]
}

const FIXTURE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs']

function pluginFilePath(dir: string, manifestPath: string): string {
  return join(dir, ...normalizePluginManifestEntryPath(manifestPath).split('/'))
}

function pluginFileUrl(dir: string, manifestPath: string): string {
  return pathToFileURL(pluginFilePath(dir, manifestPath)).href
}

/** `src/panel.check.ts` beside `src/panel.tsx`: the scenarios check renders the panel in. */
export function pluginCheckFixturePath(dir: string, entry: string): string | null {
  const stem = entry.replace(/\.[^./]+$/, '')
  return (
    FIXTURE_EXTENSIONS.map((extension) => `${stem}.check${extension}`).find((path) =>
      existsSync(pluginFilePath(dir, path))
    ) ?? null
  )
}

export type CheckPluginPanelsOptions = {
  appRoot?: string
  /** Only this panel id. */
  panel?: string
  /** Only this scenario of its `.check` file; an unknown name is reported as an issue. */
  scenario?: string
  /** Also return each render's validated tree as Orca draws it (`drawnTree`), for replay. */
  drawnTree?: boolean
}

type CheckTarget = {
  panel: string
  entry: string
  url: string
  fixture?: { path: string; url: string }
}

/** The plugin's components panels (and worker) as the check child takes them. */
async function checkTargets(
  dir: string,
  panelId?: string
): Promise<{ panels: CheckTarget[]; main: { path: string; url: string } | null }> {
  const parsed = parsePluginManifest(
    parseJsonWithoutByteOrderMark(await readFile(join(dir, 'orca-plugin.json'), 'utf8'))
  )
  if (!parsed.ok) {
    return { panels: [], main: null }
  }
  const panels = parsed.manifest.contributes.panels
    .filter((panel) => panel.ui === 'components' && (panelId === undefined || panel.id === panelId))
    .map((panel) => {
      const fixture = pluginCheckFixturePath(dir, panel.entry)
      return {
        panel: panel.id,
        entry: panel.entry,
        url: pluginFileUrl(dir, panel.entry),
        ...(fixture ? { fixture: { path: fixture, url: pluginFileUrl(dir, fixture) } } : {})
      }
    })
  const main = parsed.manifest.main
    ? { path: parsed.manifest.main, url: pluginFileUrl(dir, parsed.manifest.main) }
    : null
  return { panels, main }
}

/** Runs the check script in the plugin's own Node process, with the test hooks. */
type CheckChildInput = {
  panels: CheckTarget[]
  main: { path: string; url: string } | null
  scenario?: string
  drawnTree?: boolean
  /** Report each fixture's scenario names without mounting anything. */
  listOnly?: boolean
}

async function runCheckChild(dir: string, input: CheckChildInput, appRoot?: string) {
  const testing = pluginTestingFiles(appRoot)
  const node = await selectPluginTestNode()
  const child = await createPluginChildEnv({ ...process.env, ...node.env })
  try {
    return await runProcess({
      program: node.program,
      args: [
        '--enable-source-maps',
        '--import',
        pathToFileURL(testing.register).href,
        '--input-type=module',
        '--eval',
        PLUGIN_PANEL_CHECK_SCRIPT
      ],
      cwd: dir,
      env: {
        ...child.env,
        ORCA_PLUGIN_TEST_ROOT: dir,
        ORCA_PLUGIN_CHECK_PANELS: JSON.stringify(input)
      },
      timeoutMs: 60_000
    })
  } finally {
    await child.cleanup()
  }
}

/**
 * The scenario names `<entry>.check.ts` defines for a panel, in order; empty without the file.
 * Loads the fixture (it may import `orca/testing`), but mounts nothing.
 */
export async function readPluginCheckScenarioNames(
  dir: string,
  entry: string,
  appRoot?: string
): Promise<string[]> {
  const fixture = pluginCheckFixturePath(dir, entry)
  if (!fixture) {
    return []
  }
  const panels = [
    {
      panel: entry,
      entry,
      url: pluginFileUrl(dir, entry),
      fixture: { path: fixture, url: pluginFileUrl(dir, fixture) }
    }
  ]
  const result = await runCheckChild(dir, { panels, main: null, listOnly: true }, appRoot)
  const marker = result.stdout.lastIndexOf('__ORCA_CHECK__')
  const listed = scenarioListSchema.safeParse(
    marker === -1 ? null : JSON.parse(result.stdout.slice(marker + '__ORCA_CHECK__'.length))
  )
  if (!listed.success || !listed.data[0]) {
    throw new Error(
      `could not read ${fixture}: ${sliceAtCodeUnitLimit((result.stderr || result.stdout).trim(), 500)}`
    )
  }
  const [only] = listed.data
  if (only.issues.length > 0) {
    throw new Error(only.issues[0]?.message ?? `could not read ${fixture}`)
  }
  return only.scenarios
}

const scenarioListSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      scenarios: z.array(z.string()),
      issues: z.array(z.object({ message: z.string() }))
    })
  )
)

/** Renders every components panel once per scenario against a stand-in host, in a Node process;
 *  a plugin with a worker (`main`) runs it on the same host, so panel requests reach it. */
export async function checkPluginPanels(
  dir: string,
  options: CheckPluginPanelsOptions = {}
): Promise<PluginPanelCheck[]> {
  const { panels, main } = await checkTargets(dir, options.panel)
  if (panels.length === 0) {
    return []
  }
  const result = await runCheckChild(
    dir,
    {
      panels,
      main,
      ...(options.scenario === undefined ? {} : { scenario: options.scenario }),
      ...(options.drawnTree ? { drawnTree: true } : {})
    },
    options.appRoot
  )
  const marker = result.stdout.lastIndexOf('__ORCA_CHECK__')
  if (marker === -1) {
    // The process died before reporting (a syntax error in a module, say): report what it said.
    const message = (result.stderr || result.stdout).trim().split('\n').slice(0, 20).join('\n')
    return panels.map(({ panel, entry }) => ({
      panel,
      entry,
      elements: 0,
      summary: [],
      issues: [{ kind: 'plugin', message: message || `exited with code ${result.code}` }],
      warnings: []
    }))
  }
  const reported = checkReportSchema.parse(
    JSON.parse(result.stdout.slice(marker + '__ORCA_CHECK__'.length))
  )
  // Stacks name real paths (macOS /var is /private/var).
  const realDir = realpathSync(dir)
  return reported.map((check) => {
    const drawn =
      check.drawnTree === undefined ? undefined : parsePluginDeclarativeTree(check.drawnTree)
    const result: PluginPanelCheck = {
      panel: check.panel,
      entry: check.entry,
      elements: check.elements,
      summary: check.summary,
      issues: pluginPanelCheckIssues(realDir, check.issues),
      warnings: [...new Set(check.warnings)]
    }
    if (check.scenario !== undefined) {
      result.scenario = check.scenario
    }
    if (check.tree !== undefined) {
      result.tree = check.tree
    }
    if (drawn) {
      result.drawnTree = drawn.ok ? drawn.tree : null
    }
    return result
  })
}

/** Lines for one panel: what it drew, or each issue at its plugin location. */
export function formatPluginPanelCheck(check: PluginPanelCheck): string[] {
  const head = `${check.panel} (${check.entry}${check.scenario ? `, scenario "${check.scenario}"` : ''}): `
  if (check.issues.length === 0) {
    return [
      `${head}rendered ${check.elements} element(s)`,
      ...check.summary.map((line) => `  ${line}`),
      ...check.warnings.map((warning) => `  warning: ${warning}`)
    ]
  }
  return [
    `${head}failed`,
    ...check.issues.map(
      (issue) =>
        `  ${issue.location ?? check.entry}: ${issue.kind === 'refused' ? 'Orca would refuse this render: ' : ''}${issue.message}`
    ),
    ...check.warnings.map((warning) => `  warning: ${warning}`)
  ]
}
