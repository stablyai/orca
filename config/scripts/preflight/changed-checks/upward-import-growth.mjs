import { getTypeScript } from '../../tool-invocation/typescript-api.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { isGrowthExempt } from './growth-rule-scope.mjs'

const WAY_OUT = 'upward-import-ok:'
/** Add a folder once it imports nothing from `upper` below. A coding agent's own folder stays out: its chat may need the runtime. */
const FINISHED_MAIN_FOLDERS = [
  'ai-vault-search',
  'archive',
  'artifacts',
  'avatar-generation',
  'azure-devops',
  'bitbucket',
  'browser-passwords',
  'bun-runtime',
  'claude-accounts',
  'claude-usage',
  'cli',
  'codex-cli',
  'codex-usage',
  'command-path',
  'composio',
  'computer',
  'configuration-import',
  'credentials',
  'cursor-accounts',
  'daemon',
  'diagnostics',
  'emulator',
  'environment-doctor',
  'environment-providers',
  'external-editors',
  'foreign-sqlite-readers',
  'ghostty',
  'git',
  'gitea',
  'gitlab',
  'grok-accounts',
  'hang-watchdog',
  'host-oauth',
  'host-repo-catalog-snapshot',
  'i18n',
  'imessage',
  'jira',
  'jsonl-rpc',
  'keybindings',
  'keyboard',
  'kitty',
  'lark',
  'lib',
  'linear',
  'link-preview',
  'linux-secret-service',
  'local-builds',
  'macos-keychain',
  'macos-permissions',
  'macos-update-requirement',
  'managed-agent-cli',
  'managed-data-accounts',
  'mcp-skills',
  'minimax',
  'muse-usage',
  'network',
  'notebook',
  'observability',
  'opencode-usage',
  'perf-notices',
  'power',
  'remote-layout-snapshot',
  'remote-policies',
  'repository-icons',
  'schema-validation',
  'settings-file',
  'shell-environment',
  'speech',
  'sqlite',
  'system',
  'telegram',
  'terminal-config-import',
  'text-generation',
  'theme',
  'usage',
  'warp-themes',
  'webhooks',
  'windows-dpapi',
  'worker-thread-child-process',
  'worker-threads'
]
// A lower layer that imports the layer above it cannot be loaded, tested or reused without it.
// Type-only imports count too: the type belongs in the lower layer.
const LAYERS = [
  {
    lower: /^src\/renderer\/src\/(?:lib|store|hooks|runtime)\//,
    // Folders not finished yet; delete one once it no longer imports up. Every other folder may not start.
    unfinished:
      /^src\/renderer\/src\/(?:hooks\/(?:ipc-events\/agent-status|useEditorExternalWatch\.ts)|lib\/(?:agent-session\/(?:launch|messaging\/paste|open|resume)|notifications|workspace\/(?:activation|tabs\/close))|runtime\/(?:hosted-terminals\/creation|hosts\/connections|sync-runtime-graph|web-session-tabs-sync)|store\/(?:folder-workspaces|index\.ts|plugins\/updates|projects|slices\/(?:editor|ui|worktrees)|terminals))(?:\/|$)/,
    // components/ui holds the primitives; the next layer keeps store/ out of it.
    upper:
      /^src\/renderer\/src\/(?:components\/(?!ui\/)|app-shell\/(?:app-commands|ipc-events|window-ownership)\/)/,
    advice:
      'Renderer lib/, store/, hooks/ and runtime/ sit below components/ and the app-shell/ wiring. Move what you need down into the lower layer and import it from the component.'
  },
  {
    lower: /^src\/renderer\/src\/store\//,
    upper: /^src\/renderer\/src\/components\/ui\//,
    advice:
      'store/ holds state and actions. Put what draws something under components/ and let a component show it from state.'
  },
  {
    // Start-up files that register the handlers may import them.
    lower:
      /^src\/main\/(?!ipc\/|startup\/|backend\/[^/]+-ipc-registration\.ts$|window\/attach-main-window-services\.ts$)/,
    unfinished:
      /^src\/main\/(?:avatar-generation|backend|backend-desktop|bots|browser|core-desktop|crash-reporting|ephemeral-vm|github|host|media|native-chat|opencode|orcad|plugins|runtime|ssh|star-nag|telemetry|updater|window|workspaces\/removal\/execution)(?:\/|$)/,
    upper: /^src\/main\/ipc\//,
    advice:
      'src/main/ipc only registers handlers. Move the logic into the src/main/<domain> folder that owns it and call it from both.'
  },
  {
    lower: new RegExp(`^src/main/(?:${FINISHED_MAIN_FOLDERS.join('|')})/`),
    upper: /^src\/main\/(?:backend|backend-desktop|core-desktop|runtime|startup|window)\//,
    advice:
      'The runtime, start-up and windows are built on this folder. Move the shared type or helper down into the folder that owns it, or into src/shared if other processes use it.'
  }
]

/** The way-out comment sits above the import, whose module path may be lines below its first line. */
function hasWayOut(lines, pathLine) {
  const start = /^\s*\}/.test(lines[pathLine])
    ? lines.findLastIndex((text, line) => line < pathLine && /^\s*(?:import|export)\b/.test(text))
    : pathLine
  return lines[start - 1]?.includes(WAY_OUT) ?? false
}

/** Imports from `file` into the layer above; one module counts once per file. */
function upwardImports(file, source, { lower, upper }) {
  if (!file || source === null || !lower.test(file) || isGrowthExempt(file)) {
    return []
  }
  const ts = getTypeScript()
  const imports = new Map()
  const lines = source.split(/\r?\n/)
  for (const { fileName: specifier, pos } of ts.preProcessFile(source, true, true).importedFiles) {
    // `x` and `x.ts` are one module; `x.cts` is another, which `x` never names.
    const target = sourceImportPath(file, specifier)?.replace(/\.[jt]sx?$/, '')
    const line = source.slice(0, pos).split('\n').length - 1
    if (target && upper.test(target) && !imports.has(target) && !hasWayOut(lines, line)) {
      imports.set(target, { file, specifier, target, line: line + 1 })
    }
  }
  return [...imports.values()]
}

/**
 * Imports of modules above that no changed file of the layer imported before, when they outnumber the ones dropped.
 * So an import may move to another file, as in a split, or follow a renamed module.
 * Outside a layer's `unfinished` folders, every upward import counts.
 */
export function scanUpwardImportGrowth(changes) {
  return LAYERS.flatMap((layer) => {
    const now = changes.flatMap(({ file, source }) => upwardImports(file, source, layer))
    const before = changes.flatMap(({ basePath, baseSource }) =>
      upwardImports(basePath, baseSource, layer)
    )
    const targetsNow = new Set(now.map(({ target }) => target))
    const targetsBefore = new Set(before.map(({ target }) => target))
    const grew = targetsNow.size > targetsBefore.size
    const isFinished = (file) => !layer.unfinished?.test(file)
    return now
      .filter(({ file, target }) => isFinished(file) || (grew && !targetsBefore.has(target)))
      .map(({ file, specifier, line }) => ({
        filename: file,
        code: 'upward-import',
        message: `New import of \`${specifier}\`, which is in the layer above. ${layer.advice} If the lower layer has to call up, take a narrow host interface that the upper layer implements. If neither works, put \`// ${WAY_OUT} <reason>\` on the line above the import.`,
        labels: [{ span: { line } }],
        restores: [{ file, text: specifier }]
      }))
  })
}
