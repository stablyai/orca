import { unified } from 'unified'
import remarkParse from 'remark-parse'
import type { Root, RootContent } from 'mdast'
import { basename } from '@/lib/path'
import {
  createNativeChatFileHref,
  routeNativeChatHref
} from '../../../../shared/native-chat/file-access/native-chat-href-routing'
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
  function add(value: string, inline = false): void {
    if (!value || value.startsWith('//') || value.startsWith('#')) {
      return
    }
    const route = routeNativeChatHref(value)
    if (route.kind !== 'file') {
      return
    }
    const name = basename(route.pathText)
    if (!/\.[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(name)) {
      return
    }
    const kind = imageExtensions.test(name)
      ? 'image'
      : documentExtensions.test(name)
        ? 'document'
        : 'file'
    // Inline code is often a symbol or version number. Only infer common output files from it.
    if (!inline || kind !== 'file') {
      files.push({ name, kind, href: createNativeChatFileHref(route.pathText, 'literal') })
    }
  }
  function visit(node: Root | RootContent): void {
    if (node.type === 'link' || node.type === 'image' || node.type === 'definition') {
      add(node.url)
    } else if (node.type === 'inlineCode') {
      add(node.value, true)
    }
    if ('children' in node) {
      for (const child of node.children) {
        visit(child)
      }
    }
  }
  for (const block of message.blocks) {
    if (block.type === 'text') {
      visit(parser.parse(block.text))
    } else if (block.type === 'image-ref') {
      add(block.path ?? block.url ?? '')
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
