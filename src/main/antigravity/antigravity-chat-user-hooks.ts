import path from 'node:path'
import { parseTree, type Edit, type Node, type ParseError } from 'jsonc-parser'
import { splitByteOrderMark } from '../../shared/text/byte-order-mark'
import {
  isRelativeHookCommandPath,
  rewriteExecArgsRelativePaths,
  rewriteShellCommandRelativePaths,
  type HookShellKind
} from './antigravity-hook-command-paths'
import {
  readBoundedUserFile,
  removeContainedSubdirectoryFile,
  writeBoundedUserBytes
} from './antigravity-orca-home-config-sync'

function applyOrderedEdits(content: string, edits: readonly Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.offset - b.offset)
  const parts: string[] = []
  let pos = 0
  for (const edit of sorted) {
    if (edit.offset < pos) {
      throw new Error(`Overlapping JSON edit at offset ${edit.offset}`)
    }
    parts.push(content.slice(pos, edit.offset), edit.content)
    pos = edit.offset + edit.length
  }
  parts.push(content.slice(pos))
  return parts.join('')
}

function activeExactProperties(objectNode: Node): Map<string, Node> {
  const active = new Map<string, Node>()
  for (const prop of objectNode.children ?? []) {
    const keyNode = prop.children?.[0]
    const valNode = prop.children?.[1]
    if (keyNode && valNode && typeof keyNode.value === 'string') {
      active.set(keyNode.value, valNode)
    }
  }
  return active
}

function selectActiveProperty(objectNode: Node, lowerName: string): Node | undefined {
  // In Go encoding/json, null is a no-op for string fields but overwrites slices.
  const skipNull = lowerName === 'command' || lowerName === 'bash' || lowerName === 'powershell'
  let last: Node | undefined
  for (const prop of objectNode.children ?? []) {
    const keyNode = prop.children?.[0]
    const valNode = prop.children?.[1]
    if (!keyNode || !valNode || typeof keyNode.value !== 'string') {
      continue
    }
    if (keyNode.value.toLowerCase() !== lowerName) {
      continue
    }
    if (skipNull && valNode.type === 'null') {
      continue
    }
    last = valNode
  }
  return last
}

function pushStringEdit(edits: Edit[], node: Node, nextValue: string): void {
  if (node.value !== nextValue) {
    edits.push({ offset: node.offset, length: node.length, content: JSON.stringify(nextValue) })
  }
}

function collectHookObjectEdits(
  objectNode: Node,
  userConfigDir: string,
  platform: NodeJS.Platform,
  edits: Edit[]
): void {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const commandNode = selectActiveProperty(objectNode, 'command')
  const argsNode = selectActiveProperty(objectNode, 'args')
  const argChildren = argsNode?.type === 'array' ? (argsNode.children ?? []) : []
  const hasExecArgs = argChildren.length > 0
  const commandValue =
    commandNode?.type === 'string' && typeof commandNode.value === 'string'
      ? commandNode.value
      : undefined

  if (commandNode && commandValue !== undefined) {
    if (hasExecArgs) {
      if (isRelativeHookCommandPath(commandValue, platform)) {
        pushStringEdit(edits, commandNode, pathApi.resolve(userConfigDir, commandValue))
      }
    } else {
      const shellKind: HookShellKind = platform === 'win32' ? 'windows' : 'posix'
      const rewritten = rewriteShellCommandRelativePaths(
        commandValue,
        userConfigDir,
        shellKind,
        platform
      )
      if (rewritten.changed) {
        pushStringEdit(edits, commandNode, rewritten.value)
      }
    }
  }

  if (hasExecArgs) {
    const rawArgs = argChildren.map((child) => (child.type === 'string' ? child.value : null))
    const rewrittenArgs = rewriteExecArgsRelativePaths(
      rawArgs,
      userConfigDir,
      platform,
      commandValue
    )
    if (rewrittenArgs.changed) {
      for (let index = 0; index < argChildren.length; index++) {
        const argNode = argChildren[index]!
        const nextArg = rewrittenArgs.value[index]
        if (argNode.type === 'string' && typeof nextArg === 'string' && nextArg !== argNode.value) {
          pushStringEdit(edits, argNode, nextArg)
        }
      }
    }
    return
  }

  for (const altLower of ['bash', 'powershell'] as const) {
    const altNode = selectActiveProperty(objectNode, altLower)
    if (!altNode || altNode.type !== 'string' || typeof altNode.value !== 'string') {
      continue
    }
    const shellKind: HookShellKind = altLower === 'powershell' ? 'powershell' : 'posix'
    const rewritten = rewriteShellCommandRelativePaths(
      altNode.value,
      userConfigDir,
      shellKind,
      platform
    )
    if (rewritten.changed) {
      pushStringEdit(edits, altNode, rewritten.value)
    }
  }
}

function collectEventArrayEdits(
  eventNode: Node,
  userConfigDir: string,
  platform: NodeJS.Platform,
  edits: Edit[]
): void {
  for (const defNode of eventNode.children ?? []) {
    if (defNode.type !== 'object') {
      continue
    }
    collectHookObjectEdits(defNode, userConfigDir, platform, edits)
    const hooksNode = selectActiveProperty(defNode, 'hooks')
    if (hooksNode?.type !== 'array') {
      continue
    }
    for (const hookNode of hooksNode.children ?? []) {
      if (hookNode.type === 'object') {
        collectHookObjectEdits(hookNode, userConfigDir, platform, edits)
      }
    }
  }
}

/** Rewrites relative hook command paths against `~/.gemini/config` via surgical JSON edits. */
export function rewriteAntigravityHooksJsonForHome(
  rawBytes: Buffer,
  userConfigDir: string,
  platform: NodeJS.Platform = process.platform
): Buffer {
  const { bom, text: content } = splitByteOrderMark(rawBytes.toString('utf8'))
  const errors: ParseError[] = []
  const tree = parseTree(content, errors, { disallowComments: true, allowTrailingComma: false })
  if (!tree || tree.type !== 'object' || errors.length > 0) {
    return rawBytes
  }
  const edits: Edit[] = []
  for (const bundleNode of activeExactProperties(tree).values()) {
    if (bundleNode.type !== 'object') {
      continue
    }
    for (const eventNode of activeExactProperties(bundleNode).values()) {
      if (eventNode.type === 'array') {
        collectEventArrayEdits(eventNode, userConfigDir, platform, edits)
      }
    }
  }
  if (edits.length === 0) {
    return rawBytes
  }
  return Buffer.from(bom + applyOrderedEdits(content, edits), 'utf8')
}

/** Syncs `~/.gemini/config/hooks.json` into an isolated Orca-owned Antigravity home without failing launch. */
export async function syncAntigravityUserHooks(
  chatHome: string,
  userHome: string,
  assertCurrent?: () => void,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const userConfigDir = pathApi.join(userHome, '.gemini', 'config')
  const sourcePath = pathApi.join(userConfigDir, 'hooks.json')
  let content: Buffer | null
  try {
    content = await readBoundedUserFile(sourcePath)
  } catch (error) {
    assertCurrent?.()
    console.warn('[antigravity] user hooks not read for the chat home:', error)
    return
  }
  try {
    if (content === null) {
      await removeContainedSubdirectoryFile(chatHome, 'config', 'hooks.json', assertCurrent)
      return
    }
    const synced = rewriteAntigravityHooksJsonForHome(content, userConfigDir, platform)
    await writeBoundedUserBytes(chatHome, 'config', 'hooks.json', synced, assertCurrent)
  } catch (error) {
    assertCurrent?.()
    console.warn('[antigravity] user hooks not synced into the chat home:', error)
  }
}
