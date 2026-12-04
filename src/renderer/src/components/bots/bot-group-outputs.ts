import { unified } from 'unified'
import remarkParse from 'remark-parse'
import type { Root, RootContent } from 'mdast'
import { basename } from '@/lib/path'
import {
  createNativeChatFileHref,
  routeNativeChatHref
} from '../../../../shared/native-chat/file-access/native-chat-href-routing'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { extractTerminalFileLinks } from '../../../../shared/terminal/links/terminal-links'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { BotGroupOutputRoom } from './bot-group-output-room'

export type OutputKind = 'image' | 'document' | 'file'
type FileReference = { name: string; href: string; kind: OutputKind }
export type BotGroupOutput = FileReference & {
  id: string
  botId: string
  botName: string
  operationId: string
  timestamp: number
}
const parser = unified().use(remarkParse)
const references = new WeakMap<NativeChatMessage['blocks'], readonly FileReference[]>()
const imageExtensions = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i
const documentExtensions = /\.(?:md|pdf|docx?|pptx?|xlsx?|csv|txt|odt|ods|rtf)$/i

function messageFiles(message: NativeChatMessage): readonly FileReference[] {
  const cached = references.get(message.blocks)
  if (cached) {
    return cached
  }
  const files: FileReference[] = []
  function addPath(path: string, inferred = false): void {
    if (
      !path ||
      /[\\/]$/.test(path) ||
      path.startsWith('//') ||
      (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path) && !isWindowsAbsolutePathLike(path))
    ) {
      return
    }
    const name = basename(path)
    const kind = imageExtensions.test(name)
      ? 'image'
      : documentExtensions.test(name)
        ? 'document'
        : 'file'
    // Prose and code spans can also contain versions and symbols.
    if (!inferred || kind !== 'file') {
      files.push({ name, kind, href: createNativeChatFileHref(path, 'literal') })
    }
  }
  function addDestination(url: string): void {
    if (url.startsWith('//')) {
      return
    }
    const route = routeNativeChatHref(url)
    if (route.kind === 'file') {
      addPath(route.pathText)
    }
  }
  function visit(node: Root | RootContent, inferPaths = true): void {
    if (node.type === 'link' || node.type === 'image' || node.type === 'definition') {
      addDestination(node.url)
    } else if (inferPaths && node.type === 'inlineCode') {
      addPath(node.value, true)
    } else if (inferPaths && node.type === 'text') {
      for (const link of extractTerminalFileLinks(node.value)) {
        addPath(link.pathText, true)
      }
    }
    if ('children' in node) {
      for (const child of node.children) {
        visit(child, inferPaths && node.type !== 'link' && node.type !== 'linkReference')
      }
    }
  }
  for (const block of message.blocks) {
    if (block.type === 'text') {
      visit(parser.parse(block.text))
    } else if (block.type === 'image-ref') {
      if (block.path) {
        addPath(block.path)
      } else if (block.url) {
        addDestination(block.url)
      }
    }
  }
  references.set(message.blocks, files)
  return files
}

export function collectBotGroupOutputs(
  rows: ReturnType<BotGroupOutputRoom['rows']['read']>,
  turns: BotGroupOutputRoom['turns']
): BotGroupOutput[] {
  const outputs = new Map<string, BotGroupOutput>()
  for (const [operationId, messages] of rows) {
    const source = turns.get(operationId)
    if (!source) {
      continue
    }
    const { botId, botName } = source.turn
    for (const message of messages) {
      if (message.role !== 'assistant') {
        continue
      }
      const timestamp = message.timestamp ?? source.createdAt
      for (const file of messageFiles(message)) {
        const id = JSON.stringify([botId, file.href])
        if ((outputs.get(id)?.timestamp ?? -Infinity) <= timestamp) {
          outputs.set(id, { ...file, id, botId, botName, operationId, timestamp })
        }
      }
    }
  }
  return [...outputs.values()].sort((a, b) => b.timestamp - a.timestamp)
}
