import {
  ContentBlockSchema,
  type ContentBlock,
  type SessionConfigOption
} from '../acp/generated/acp-protocol.generated'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { vibeObject, vibeObjects, vibeString, type VibeObject } from './vibe-wire-values'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

const promptSchema = lazyZodSchema(() => ContentBlockSchema.array())
export const vibePromptBlocks = (value: unknown): ContentBlock[] => promptSchema.parse(value)

function vibeThinkingLevels(model: VibeObject): string[] {
  return Array.isArray(model.thinkingLevels) ? model.thinkingLevels.map(vibeString) : []
}

export function vibeListedModels(config: VibeObject): AgentSessionModelOption[] {
  const active = vibeObject(config.activeModel)
  return vibeObjects(config.models).map((model) => ({
    id: vibeString(model.alias),
    label: vibeString(model.displayName ?? model.name),
    isDefault: model.alias === active.alias,
    efforts: vibeThinkingLevels(model).map((value) => ({ value, label: value }))
  }))
}

export function vibeConfigOptions(config: VibeObject, session: VibeObject): SessionConfigOption[] {
  const active = vibeObject(config.activeModel)
  const model = String(session.model ?? active.alias)
  const selected = vibeObjects(config.models).find((row) => row.alias === model) ?? active
  const levels = vibeThinkingLevels(selected)
  const thinking = session.reasoningEffort ?? selected.thinking ?? active.thinking
  return [
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: model,
      options: vibeObjects(config.models).map((row) => ({
        value: vibeString(row.alias),
        name: String(row.displayName ?? row.name)
      }))
    },
    ...(levels.length
      ? [
          {
            type: 'select' as const,
            id: 'thinking',
            name: 'Thinking',
            category: 'thought_level' as const,
            currentValue: typeof thinking === 'string' ? thinking : '',
            options: levels.map((value) => ({ value, name: value }))
          }
        ]
      : []),
    {
      type: 'select',
      id: 'mode',
      name: 'Permissions',
      category: 'mode',
      currentValue: String(vibeObject(session.approvalPolicy ?? {}).name ?? 'ask'),
      options: ['ask', 'accept-edits', 'smart-approve', 'auto-approve'].map((value) => ({
        value,
        name: value
      }))
    }
  ]
}

export function vibePromptContent(prompt: ContentBlock[]): VibeObject[] {
  return prompt.map((block): VibeObject => {
    if (block.type === 'text') {
      return { type: 'text', text: block.text }
    }
    if (block.type === 'image') {
      return {
        type: 'image',
        attachment: {
          source: { kind: 'inline', data: block.data },
          alias: 'image',
          mimeType: block.mimeType
        }
      }
    }
    if (block.type === 'resource_link') {
      return {
        type: 'resource',
        resource: { kind: 'link', uri: block.uri, name: block.name, mediaType: block.mimeType }
      }
    }
    if (block.type === 'resource') {
      return {
        type: 'resource',
        resource: { ...block.resource, kind: 'text' in block.resource ? 'text' : 'blob' }
      }
    }
    throw new Error('Mistral Vibe does not support this prompt content')
  })
}

export function vibeMcpServers(value: unknown): VibeObject[] {
  return vibeObjects(value).map((server) =>
    server.type === 'http'
      ? {
          name: server.name,
          transport: 'http',
          url: server.url,
          headers: Object.fromEntries(
            vibeObjects(server.headers).map((header) => [vibeString(header.name), header.value])
          )
        }
      : {
          name: server.name,
          transport: 'stdio',
          command: server.command,
          args: server.args,
          env: Object.fromEntries(
            vibeObjects(server.env).map((variable) => [vibeString(variable.name), variable.value])
          )
        }
  )
}
