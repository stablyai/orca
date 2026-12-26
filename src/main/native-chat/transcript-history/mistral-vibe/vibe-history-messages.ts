import { failedVibeEffect } from './vibe-history-updates'
import type {
  NativeChatMessage,
  NativeChatBlock
} from '../../../../shared/native-chat/native-chat-types'
import {
  vibeNumber,
  vibeObject,
  vibeObjects,
  vibeString,
  type VibeObject
} from './vibe-wire-values'

export function vibeHistoryMessages(entries: VibeObject[]): NativeChatMessage[] {
  return entries.flatMap((entry, index): NativeChatMessage[] => {
    const base = {
      id: vibeString(entry.id),
      timestamp: vibeNumber(entry.createdAt),
      source: 'transcript' as const,
      transcriptOrder: index,
      transcriptOffset: index,
      ...(typeof entry.turnId === 'string' ? { turnId: entry.turnId } : {})
    }
    if (entry.type === 'message') {
      const role = entry.role
      if (role !== 'user' && role !== 'assistant' && role !== 'system') {
        throw new Error('Invalid Vibe message role')
      }
      const blocks = vibeObjects(entry.content).flatMap((block): NativeChatBlock[] => {
        if (block.type === 'text') {
          return [{ type: 'text', text: vibeString(block.text) }]
        }
        if (block.type === 'image') {
          const attachment = vibeObject(block.attachment)
          const source = vibeObject(attachment.source)
          if (source.kind === 'inline') {
            return [
              {
                type: 'image-ref',
                url: `data:${vibeString(attachment.mimeType)};base64,${vibeString(source.data)}`
              }
            ]
          }
          if (source.kind === 'file') {
            return [{ type: 'image-ref', path: vibeString(source.path) }]
          }
        }
        if (block.type === 'resource') {
          const resource = vibeObject(block.resource)
          return [
            {
              type: 'text',
              text:
                typeof resource.text === 'string'
                  ? `${vibeString(resource.uri)}\n${resource.text}`
                  : vibeString(resource.uri)
            }
          ]
        }
        return []
      })
      return blocks.length ? [{ ...base, role, blocks }] : []
    }
    if (entry.type === 'reasoning') {
      return [
        { ...base, role: 'reasoning', blocks: [{ type: 'text', text: vibeString(entry.text) }] }
      ]
    }
    if (entry.type === 'effect') {
      const detail = vibeObject(entry.detail)
      const state = vibeObject(entry.state)
      const messages: NativeChatMessage[] = [
        {
          ...base,
          role: 'assistant',
          blocks: [
            {
              type: 'tool-call',
              callId: base.id,
              name: String(detail.toolName ?? detail.kind),
              input: detail.input ?? {}
            }
          ]
        }
      ]
      const output =
        typeof state.outputText === 'string' && state.outputText
          ? state.outputText
          : state.error != null
            ? JSON.stringify(state.error)
            : state.output != null
              ? JSON.stringify(state.output)
              : ''
      const isError = failedVibeEffect(state.status)
      if (output || isError) {
        messages.push({
          ...base,
          id: `${base.id}:result`,
          role: 'tool',
          blocks: [
            {
              type: 'tool-result',
              callId: base.id,
              output,
              isError
            }
          ]
        })
      }
      return messages
    }
    return []
  })
}
