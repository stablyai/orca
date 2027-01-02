import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseSync, Visitor } from 'rolldown/utils'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { trackedSourceEntries } from '../ratchet-baseline/ratchet-baseline.mjs'

// Each area runs in another process or on another device, or is type-checked without the others.
// Type-only imports count too: one such line put 56 files of src/main into the phone's type check.

/** Tests may import across areas. In mobile/, other test support may not: the phone's type check reads it. */
const TEST_FILE =
  /\.(?:test|spec|bench|eval|test-fixture)\.tsx?$|^src\/.*(?:\/testing\/[^/]*|-test)-fixture\.tsx?$/
/** Plain JavaScript elsewhere is build scripts. */
const SOURCE_FILE = /\.[cm]?tsx?$|^src\/renderer\/.*\.[cm]?jsx?$/
const AREA = /^(?:src\/(shared|main|preload|renderer|cli|packages)|(mobile))\//
/** `typesFrom` areas may be imported for their types. */
const RULES = {
  shared: {
    forbidden: ['main', 'preload', 'renderer', 'cli', 'mobile'],
    advice:
      'src/shared is for types and pure logic that several processes use. Move what this file needs into src/shared, pass it in as a parameter, or move this file to the one process that runs it.'
  },
  main: {
    forbidden: ['preload', 'renderer', 'cli', 'mobile'],
    advice:
      'src/main also runs on hosts without a window. Move what both sides need to src/shared; to make the window do something, send it an event.'
  },
  preload: {
    forbidden: ['main', 'renderer', 'cli', 'mobile'],
    advice:
      'src/preload only passes calls on. Move types and constants that both sides need to src/shared, and logic to src/main behind an IPC or RPC call.'
  },
  renderer: {
    forbidden: ['main', 'preload', 'cli', 'mobile'],
    typesFrom: ['preload'],
    advice:
      'The renderer reaches main through an RPC method or window.api. Move what both sides need to src/shared. From src/preload, take only types, with `import type`.'
  },
  cli: {
    forbidden: ['preload', 'renderer', 'mobile'],
    advice: 'Move what both sides need to src/shared.'
  },
  mobile: {
    forbidden: ['main', 'preload', 'renderer', 'cli'],
    advice:
      'The phone talks to a host over RPC. Move the message types and pure logic that both sides need to src/shared.'
  },
  packages: {
    forbidden: ['shared', 'main', 'preload', 'renderer', 'cli', 'mobile'],
    advice:
      'A package knows nothing about the app that uses it. Pass in what it needs, or move the code out of src/packages.'
  }
}

/** Not `isTestOnlySourcePath`: that also matches shipped code such as push-test-result.ts. */
const TEST_SUPPORT =
  /[.-](?:fixtures?|test-harness|test-support)\.tsx?$|\/(?:testing|__fixtures__)\//
/** Folders that may not know some other folders of their own area. Paths are prefixes. Test support is exempt. */
const FOLDER_RULES = [
  {
    name: 'A helper for input, lists, focus or the clipboard',
    folders: [
      'src/renderer/src/lib/clipboard/',
      'src/renderer/src/lib/dom/',
      'src/renderer/src/lib/keyboard-layout/',
      'src/renderer/src/lib/list-interaction/',
      'src/renderer/src/lib/overlay-interaction/',
      'src/renderer/src/lib/text-input/',
      'src/renderer/src/lib/window-activity/'
    ],
    forbidden: ['src/renderer/src/store/', 'src/renderer/src/runtime/'],
    advice:
      "These helpers work for any feature, so they know neither the app's state nor its hosts. Pass in the value or a callback, or move this code next to the feature that uses it."
  },
  {
    name: 'The reader of agent transcripts',
    folders: ['src/main/native-chat/transcript-'],
    forbidden: ['src/main/runtime/', 'src/main/bots/'],
    advice:
      'The transcript-* files only read the log that an agent in a terminal writes. Pass in what they need, or move this code to the file in src/main/runtime or src/main/bots that calls them.'
  },
  {
    name: 'The runtime below its RPC methods',
    folders: [
      'src/main/runtime/agent-senders/',
      'src/main/runtime/agent-state-rules/',
      'src/main/runtime/artifacts/',
      'src/main/runtime/browser/',
      'src/main/runtime/browser-host/',
      'src/main/runtime/client/',
      'src/main/runtime/construction/',
      'src/main/runtime/desktop-browser-bridge/',
      'src/main/runtime/events/',
      'src/main/runtime/files/',
      'src/main/runtime/integrations/',
      'src/main/runtime/mobile-cloud-relay/',
      'src/main/runtime/mobile-desktop-relay/',
      'src/main/runtime/project-context/',
      'src/main/runtime/push/',
      'src/main/runtime/repositories/',
      'src/main/runtime/session-construction/',
      'src/main/runtime/session-lifecycle/',
      'src/main/runtime/session-tabs/',
      'src/main/runtime/sidebar-inputs/',
      'src/main/runtime/speech/',
      'src/main/runtime/threads/',
      'src/main/runtime/view-facts/',
      'src/main/runtime/window-ownership/',
      'src/main/runtime/workspace-layout/'
    ],
    forbidden: ['src/main/runtime/rpc/methods/'],
    advice:
      'An RPC method calls the runtime, not the other way round. Move the logic both need into the runtime folder that owns it, and let the method call it there.'
  },
  {
    name: 'The store',
    folders: ['src/renderer/src/store/'],
    forbidden: [
      'src/renderer/src/components/',
      'src/renderer/src/app-shell/app-commands/',
      'src/renderer/src/app-shell/ipc-events/',
      'src/renderer/src/app-shell/window-ownership/'
    ],
    advice:
      'Move the rule or type the store needs to src/renderer/src/lib and import it from both sides, or, if the store must call up, add the import with its reason to EXCEPTIONS in this check.'
  }
]

/** A path that ends in `/` stands for the whole folder; a list of files makes one exception for each. */
const EXCEPTIONS = [
  {
    from: 'src/main/browser/extensions/profile-sessions/browser-extension-offscreen-media-guard.ts',
    to: 'src/preload/browser/extensions/documents/browser-extension-offscreen-media-stub',
    why: 'main injects this function into extension pages, where it runs like a preload script'
  },
  {
    from: 'src/main/browser/guest-lifecycle/browser-guest-shared-worker-guard.ts',
    to: 'src/preload/browser/workers/browser-guest-shared-worker-guard',
    why: 'main injects into frames the same function that preload installs in pages'
  },
  {
    from: 'src/main/',
    to: 'src/renderer/src/i18n/locales/',
    why: 'translations are data that main reads too'
  },
  {
    from: 'src/renderer/src/runtime/usage-analytics/runtime-usage-provider-api.ts',
    to: 'src/preload/usage/usage-provider-api',
    why: 'builds the same API over RPC, for the web client and for remote hosts'
  },
  {
    from: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-client.ts',
    to: 'src/main/worker-threads/worker-thread-entry-path',
    why: 'main and `orca serve` start this worker; the renderer never loads the file'
  },
  {
    from: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-client.ts',
    to: 'src/main/worker-threads/worker-thread-spawn',
    why: 'main and `orca serve` start this worker; the renderer never loads the file'
  },
  {
    from: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts',
    to: 'src/main/worker-threads/worker-send-ledger',
    why: 'the worker above reports its large messages as every other worker does'
  },
  {
    from: 'src/renderer/src/store/folder-workspaces/folder-workspace-removal.ts',
    to: 'src/renderer/src/components/sidebar/workspace-actions/deletion/folder-workspace-delete',
    why: 'loads the delete action that its failure notice offers'
  },
  {
    from: 'src/renderer/src/store/folder-workspaces/folder-workspace-removal.ts',
    to: 'src/renderer/src/components/sidebar/workspace-actions/deletion/load-delete-worktree-failure-toast',
    why: 'shows a notice that draws, when the action ends'
  },
  {
    from: 'src/renderer/src/store/projects/project-wsl-filesystem-boundary-advisory.ts',
    to: 'src/renderer/src/components/wsl-move/start-move/wsl-mapped-drive-advisory-move',
    why: 'loads the move dialog that its notice offers'
  },
  {
    from: 'src/renderer/src/store/slices/worktrees/create/create-worktree.ts',
    to: 'src/renderer/src/components/sidebar/workspace-creation/base-ref-update/created-worktree-base-ref-notices',
    why: 'shows a notice that draws, when the action ends'
  },
  {
    from: 'src/renderer/src/store/slices/worktrees/teardown/complete-preserved-branch-cleanup.ts',
    to: 'src/renderer/src/components/sidebar/workspace-actions/deletion/preserved-branches/preserved-branch-toast',
    why: 'shows a notice that draws, when the action ends'
  },
  {
    from: 'src/renderer/src/store/slices/worktrees/teardown/force-delete-preserved-branch.ts',
    to: 'src/renderer/src/components/sidebar/workspace-actions/deletion/preserved-branches/preserved-branch-failure-rows',
    why: 'shows a notice that draws, when the action ends'
  },
  {
    from: [
      'src/renderer/src/store/slices/ui/ui-slice-contract-contextual.ts',
      'src/renderer/src/store/slices/ui/ui-slice-settings-actions.ts'
    ],
    to: 'src/renderer/src/components/settings/navigation/settings-navigation-types',
    why: 'the list of Settings pages, kept beside the pages'
  },
  {
    from: [
      'src/renderer/src/store/slices/worktrees/session/worktree-identity-rename-state.ts',
      'src/renderer/src/store/slices/worktrees/teardown/purge/worktree-purge-state.ts',
      'src/renderer/src/store/slices/worktrees/teardown/remove-worktree-store-cleanup.ts'
    ],
    to: 'src/renderer/src/components/editor/combined-diff/remember-view/combined-diff-view-cache',
    why: 'a renamed or removed workspace must move or clear the view that the combined diff remembers'
  },
  {
    from: 'src/renderer/src/store/slices/worktrees/session/set-active-worktree.ts',
    to: 'src/renderer/src/components/terminal-pane/pty-transport/remote-runtime/attachment/host-slept-terminals',
    why: 'can move to runtime/ once the open pull requests in remote-runtime-pty-transport.ts have landed'
  },
  {
    from: 'src/renderer/src/store/index.ts',
    to: 'src/renderer/src/components/terminal-pane/pty-transport/delivery/pty-notice-exit',
    why: 'the terminal transport asks the store which shutdowns are pending'
  },
  {
    from: [
      'src/renderer/src/store/terminals/sleep/terminal-pane-hibernation.ts',
      'src/renderer/src/store/terminals/sleep/terminal-shutdown-guards.ts'
    ],
    to: 'src/renderer/src/components/terminal-pane/pty-transport/shutdown/pty-shutdown-data-suspension',
    why: 'the terminal transport keeps the exits and output that arrive during a shutdown'
  },
  {
    from: [
      'src/renderer/src/store/terminals/sleep/terminal-shutdown-guards.ts',
      'src/renderer/src/store/terminals/sleep/terminal-shutdown-state.ts'
    ],
    to: 'src/renderer/src/components/terminal-pane/pty-transport/shutdown/pty-shutdown-exit-deferral',
    why: 'the terminal transport keeps the exits and output that arrive during a shutdown'
  },
  {
    from: 'src/renderer/src/store/terminals/sleep/terminal-shutdown-guards.ts',
    to: 'src/renderer/src/components/terminal-pane/pty-transport/delivery/pty-pre-handler-buffer',
    why: 'a shutdown drops what the transport still holds for a pane that never listened'
  },
  {
    from: 'src/renderer/src/store/workspace-layout/frames/frame-closed-terminal-tabs.ts',
    to: 'src/renderer/src/components/terminal-pane/pty-transport/delivery/pty-dispatcher',
    why: "the window's one PTY exit fan-out lives with the terminal panes"
  },
  {
    from: 'src/renderer/src/store/workspace-layout/frames/frame-closed-terminal-tabs.ts',
    to: 'src/renderer/src/components/terminal-pane/pty-transport/delivery/pty-pre-handler-buffer',
    why: "an exit heard before the close's frame is kept only there"
  },
  {
    from: [
      'src/renderer/src/store/slices/worktrees/teardown/removed-worktree-renderer-teardown.ts',
      'src/renderer/src/store/terminals/parking/terminal-parking-input-owner.ts',
      'src/renderer/src/store/terminals/retirement/retired-terminal-tab-state-sweep.ts',
      'src/renderer/src/store/terminals/retirement/terminal-tab-close.ts',
      'src/renderer/src/store/terminals/sleep/terminal-shutdown-guards.ts'
    ],
    to: 'src/renderer/src/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry',
    why: 'closing a terminal must stop the watcher that stands in for its parked pane'
  }
].flatMap(({ from, ...rest }) => [from].flat().map((file) => ({ from: file, ...rest })))

// Parsing every file takes ten times as long, so only those with a quoted path into a forbidden area are parsed.
const QUOTED_PATH = /['"`](?=((?:\.|#shared\/|@\/|@renderer\/|@orca\/test-host\/)[^'"`\n]*))/g

function areaOf(file) {
  const match = AREA.exec(file)
  return match?.[1] ?? match?.[2]
}

function isCheckedSource(file) {
  return Boolean(areaOf(file)) && SOURCE_FILE.test(file) && !TEST_FILE.test(file)
}

/** mobile/ has its own aliases: `@/` stays inside it, and `@orca/test-host/` is this repo's `src/`. */
function mobileImportPath(file, specifier) {
  if (specifier.startsWith('@orca/test-host/')) {
    return specifier.replace('@orca/test-host/', 'src/')
  }
  return specifier.startsWith('.') ? sourceImportPath(file, specifier) : null
}

const startsWithAny = (path, prefixes) => prefixes.some((prefix) => path.startsWith(prefix))

/** The path that `specifier` names in `file` and what forbids it, if `file` may not import from there. */
function forbiddenTarget(file, specifier) {
  // The type checker also resolves a path written with backslashes.
  const path = specifier.replaceAll(/\\+/g, '/')
  const resolve = file.startsWith('mobile/') ? mobileImportPath : sourceImportPath
  const to = resolve(file, path)?.replace(/\.[jt]sx?$/, '')
  const from = areaOf(file)
  const area = to && areaOf(`${to}/`)
  if (RULES[from].forbidden.includes(area)) {
    return { to, area, rule: `${from} may not import ${area}`, advice: RULES[from].advice }
  }
  const folder = FOLDER_RULES.find(
    ({ folders, forbidden }) =>
      area &&
      startsWithAny(file, folders) &&
      startsWithAny(`${to}/`, forbidden) &&
      !TEST_SUPPORT.test(file)
  )
  return folder
    ? { to, area, rule: `${folder.name} may not import this`, advice: folder.advice }
    : null
}

const isImportMeta = (node) => node?.type === 'MetaProperty' && node.meta.name === 'import'

/** What a file loads or takes types from, as `{ source, typeOnly }`; `source` is the path's node. */
function moduleRequests(file, text) {
  const { program, errors } = parseSync(file, text)
  if (errors.length > 0) {
    throw new Error(`Cannot parse ${file}, so its imports cannot be checked.`)
  }
  const requests = []
  const add = (source, typeOnly = false) => requests.push({ source, typeOnly })
  const addStatement = ({ source, specifiers = [], importKind, exportKind }) => {
    const kind = importKind ?? exportKind
    const namesOnlyTypes =
      specifiers.length > 0 &&
      specifiers.every((name) => (name.importKind ?? name.exportKind) === 'type')
    add(source, kind === 'type' || namesOnlyTypes)
  }
  new Visitor({
    ImportDeclaration: addStatement,
    ExportNamedDeclaration: addStatement,
    ExportAllDeclaration: addStatement,
    TSImportType: ({ source }) => add(source, true),
    TSModuleDeclaration: ({ id }) => add(id, true),
    TSImportEqualsDeclaration: ({ moduleReference, importKind }) =>
      add(moduleReference.expression, importKind === 'type'),
    ImportExpression: ({ source }) => add(source),
    CallExpression: ({ callee, arguments: args }) => {
      const loads =
        callee.name === 'require' ||
        (isImportMeta(callee.object) && callee.property.name === 'glob')
      if (loads) {
        const paths = args[0]?.type === 'ArrayExpression' ? args[0].elements : [args[0]]
        paths.forEach((path) => add(path))
      }
    },
    NewExpression: ({ callee, arguments: args }) => {
      if (callee.name === 'URL' && isImportMeta(args[1]?.object)) {
        add(args[0])
      }
    }
  }).visit(program)
  return requests
}

/** The text a path starts with, as far as the code spells it out. */
function pathStart(node) {
  return node?.type === 'BinaryExpression'
    ? pathStart(node.left)
    : (node?.value ?? node?.quasis?.[0].value.cooked)
}

/** Imports that `file` may not have, as `{ file, line, to, rule, advice }`. */
function forbiddenImports(file, text) {
  if (![...text.matchAll(QUOTED_PATH)].some(([, path]) => forbiddenTarget(file, path))) {
    return []
  }
  const { typesFrom = [] } = RULES[areaOf(file)]
  return moduleRequests(file, text).flatMap(({ source, typeOnly }) => {
    const specifier = pathStart(source)
    const target = typeof specifier === 'string' ? forbiddenTarget(file, specifier) : null
    if (!target || (typeOnly && typesFrom.includes(target.area))) {
      return []
    }
    const { to, rule, advice } = target
    return [{ file, line: text.slice(0, source.start).split('\n').length, to, rule, advice }]
  })
}

const covers = (allowed, path) =>
  allowed.endsWith('/') ? path.startsWith(allowed) : path === allowed

function exceptionFor({ file, to }) {
  return EXCEPTIONS.find((exception) => covers(exception.from, file) && covers(exception.to, to))
}

export function main(root = process.cwd()) {
  const used = new Set()
  const goneFolders = new Set(FOLDER_RULES.flatMap(({ folders }) => folders))
  const failures = []
  let count = 0
  for (const [file, text] of trackedSourceEntries(root, ['src', 'mobile'], isCheckedSource)) {
    count++
    goneFolders.forEach((folder) => file.startsWith(folder) && goneFolders.delete(folder))
    for (const found of forbiddenImports(file, text)) {
      const exception = exceptionFor(found)
      if (exception) {
        used.add(exception)
      } else {
        failures.push(found)
      }
    }
  }
  for (const { file, line, to, rule, advice } of failures) {
    console.error(
      `::error file=${file},line=${line}::${rule}: ${file}:${line} imports ${to}.\n  ${advice}`
    )
  }
  const unused = EXCEPTIONS.filter((exception) => !used.has(exception))
  for (const { from, to } of unused) {
    console.error(`::error::No longer needed, so delete it from EXCEPTIONS: ${from} -> ${to}`)
  }
  for (const folder of goneFolders) {
    console.error(
      `::error::No file except tests matches ${folder} in FOLDER_RULES any more. Write the new path, or delete it.`
    )
  }
  if (failures.length + unused.length + goneFolders.size > 0) {
    console.error(
      '\nThe allowed directions are RULES and FOLDER_RULES in config/scripts/static-analysis/process-boundaries/check-area-direction-ratchet.mjs. If an import must stay, add it to EXCEPTIONS there and say why.'
    )
    return 1
  }
  console.log(
    `area-direction OK — ${count} files, ${EXCEPTIONS.length} named exceptions, no other import against the allowed directions.`
  )
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
