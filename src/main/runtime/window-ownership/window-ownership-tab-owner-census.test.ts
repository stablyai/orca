import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript-api'
import { describe, expect, it } from 'vitest'

// R4: in a split workspace a tab, pane or PTY may be drawn by a tab window, so a reader that holds one
// must ask for its tab's owner. A workspace-only lookup inside a function that names a tab, pane or PTY
// id, without passing that id along, is a reader still resolving by workspace.
const WORKSPACE_ONLY = new Set([
  'ownerOf',
  'ownerOfWorkspace',
  'ownerWindow',
  'resolveOwnerWindow',
  'sendToWorkspaceOwner',
  'sendToWorktreeOwner',
  'resolveWindowForWorktree',
  'ownerWindowKeyForWorkspaceKey'
])
const TAB_NAMES = new Set(['tabId', 'paneKey', 'leafId', 'ptyId', 'browserPageId', 'sourceTabId'])
/** Channels whose payload names its tab inside an event object, which the name check cannot see. */
const TAB_PAYLOAD_CHANNELS = new Set([
  'ui:agentLaunchPaneVerdict',
  'ui:startupDraftNotPasted',
  'ui:publishAgentLaunchTab',
  'ui:focusTerminal',
  'ui:focusEditorTab',
  'ui:revealEditorTabFromRuntime',
  'ui:splitTerminal'
])

/** Fallbacks for what has no tab yet: each resolves by workspace only when the tab is unknown. */
const ALLOWED = new Set([
  // The tab-aware lookups' own fallback with no tab window or no tab.
  'runtime/window-ownership/window-ownership-reader.ts:ownerOf',
  // A tab move's source of truth for "the workspace's own window" (the receiver of a move back).
  'runtime/window-ownership/window-group-commit.ts:ownerOfWorkspace',
  'runtime/window-ownership/window-group-transfer.ts:ownerOfWorkspace',
  'runtime/window-ownership/window-group-release.ts:ownerOfWorkspace',
  // An unbound PTY (not yet in a tab) belongs to its workspace's window.
  'window/ownership/desktop-window-ownership-adapter.ts:ownerWindow',
  'window/runtime-notifier/runtime-notifier-targets.ts:sendToWorkspaceOwner',
  // A resume with no pane wakes every sleeping agent of the workspace.
  'window/runtime-notifier/runtime-notifier-targets.ts:resolveWindowForWorktree'
])

const MAIN = path.resolve(__dirname, '../..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      return sourceFiles(full)
    }
    return entry.name.endsWith('.ts') && !entry.name.includes('.test') ? [full] : []
  })
}

function bindingNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) {
    into.add(name.text)
    return
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) {
      bindingNames(element.name, into)
    }
  }
}

/** Identifiers a function names in its parameters and own body, not in nested functions. */
function namesIn(fn: ts.SignatureDeclaration): Set<string> {
  const names = new Set<string>()
  for (const parameter of fn.parameters) {
    bindingNames(parameter.name, names)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      names.add(node.text)
    }
    if (!ts.isFunctionLike(node)) {
      ts.forEachChild(node, visit)
    }
  }
  if ('body' in fn && fn.body) {
    ts.forEachChild(fn.body, visit)
  }
  return names
}

function mentionsTab(node: ts.Node): boolean {
  let found = false
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child) && TAB_NAMES.has(child.text)) {
      found = true
    }
    if (!found) {
      ts.forEachChild(child, visit)
    }
  }
  visit(node)
  return found
}

/** The arguments that pick the window: those before a channel name (a payload naming a tab does not route it). */
function routingArguments(call: ts.CallExpression): readonly ts.Expression[] {
  const channel = call.arguments.findIndex((argument) => ts.isStringLiteralLike(argument))
  return channel === -1 ? call.arguments : call.arguments.slice(0, channel)
}

export function workspaceOnlyTabReaders(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : null
      let fn: ts.Node | undefined = node.parent
      while (fn && !ts.isFunctionLike(fn)) {
        fn = fn.parent
      }
      const channel = node.arguments.find((argument) => ts.isStringLiteralLike(argument))
      if (
        callee &&
        WORKSPACE_ONLY.has(callee) &&
        channel &&
        ts.isStringLiteralLike(channel) &&
        TAB_PAYLOAD_CHANNELS.has(channel.text)
      ) {
        found.push(callee)
      } else if (
        callee &&
        WORKSPACE_ONLY.has(callee) &&
        fn &&
        ts.isFunctionLike(fn) &&
        [...namesIn(fn)].some((name) => TAB_NAMES.has(name)) &&
        !routingArguments(node).some(mentionsTab)
      ) {
        found.push(callee)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('tab-owner census (R4)', () => {
  it('flags a workspace-only lookup next to a tab, and passes one that carries it', () => {
    expect(
      workspaceOnlyTabReaders(
        'a.ts',
        'const focus = (tabId: string, ws: W) => sendToWorkspaceOwner(ws, "ui:focus", { id: 1 })'
      )
    ).toEqual(['sendToWorkspaceOwner'])
    expect(
      workspaceOnlyTabReaders(
        'b.ts',
        'const focus = (tabId: string, ws: W) => sendToWorkspaceOwner(ws, "ui:focus", { tabId })'
      )
    ).toEqual(['sendToWorkspaceOwner'])
    expect(
      workspaceOnlyTabReaders('c.ts', 'const at = (ws: W, paneKey: string) => ownerOf(ws, paneKey)')
    ).toEqual([])
    expect(workspaceOnlyTabReaders('d.ts', 'const at = (ws: W) => ownerOf(ws)')).toEqual([])
    expect(
      workspaceOnlyTabReaders(
        'e.ts',
        "const v = (event: E) => sendToWorktreeOwner(event.worktreeId, 'ui:agentLaunchPaneVerdict', event)"
      )
    ).toEqual(['sendToWorktreeOwner'])
  })

  it('every main reader that holds a tab, pane or PTY resolves its tab owner', () => {
    const offenders = sourceFiles(MAIN).flatMap((file) => {
      const relative = path.relative(MAIN, file).split(path.sep).join('/')
      return workspaceOnlyTabReaders(file, readFileSync(file, 'utf8'))
        .map((callee) => `${relative}:${callee}`)
        .filter((site) => !ALLOWED.has(site))
    })
    expect(offenders).toEqual([])
  })
})
