import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { ReviewConnection } from './model-review'

type Endpoint = Pick<ReviewConnection, 'protocol' | 'base'>
type Binding = Endpoint & { keyName: string; baseName: string; modelName: string }

function binding(prefix: string, base: string, protocol: Endpoint['protocol'] = 'chat'): Binding {
  return {
    protocol,
    base,
    keyName: `${prefix}_API_KEY`,
    baseName: `${prefix}_BASE_URL`,
    modelName: `${prefix}_MODEL`
  }
}

const providers = {
  openai: binding('OPENAI', 'https://api.openai.com/v1'),
  anthropic: binding('ANTHROPIC', 'https://api.anthropic.com', 'messages'),
  google: {
    ...binding('GEMINI', 'https://generativelanguage.googleapis.com', 'gemini'),
    baseName: 'GOOGLE_GEMINI_BASE_URL'
  },
  deepseek: binding('DEEPSEEK', 'https://api.deepseek.com'),
  xai: binding('XAI', 'https://api.x.ai/v1'),
  mistral: binding('MISTRAL', 'https://api.mistral.ai/v1'),
  moonshot: binding('MOONSHOT', 'https://api.moonshot.ai/v1'),
  openrouter: binding('OPENROUTER', 'https://openrouter.ai/api/v1')
}

export function reviewBase(protocol: Endpoint['protocol'], base: string) {
  const url = base.replace(/\/+$/, '')
  if (protocol === 'gemini' && !url.endsWith('/v1beta')) {
    return `${url}/v1beta`
  }
  return protocol === 'messages' && !url.endsWith('/v1') ? `${url}/v1` : url
}

export function knownModelEndpoint(provider: string): Endpoint {
  const entry = Object.entries(providers).find(([name]) => name === provider)?.[1]
  if (!entry) {
    throw new Error('Unknown model service.')
  }
  return { protocol: entry.protocol, base: reviewBase(entry.protocol, entry.base) }
}

// Use only the selected agent's own settings, never a shell-wide key. Mixing
// a key from one overlay with a URL from another could send it to a third party.
function providerBindings(agent: TuiAgent, env: Readonly<Record<string, string>>) {
  const entries = Object.values(providers)
  if (
    agent === 'copilot' &&
    (env.COPILOT_PROVIDER_BASE_URL || env.COPILOT_PROVIDER_TYPE || env.COPILOT_PROVIDER_API_KEY)
  ) {
    const type = env.COPILOT_PROVIDER_TYPE ?? 'openai'
    if (
      !['openai', 'anthropic'].includes(type) ||
      !env.COPILOT_PROVIDER_API_KEY ||
      !env.COPILOT_PROVIDER_BASE_URL
    ) {
      throw new Error('Unsupported Copilot connection.')
    }
    entries.push({
      ...binding('COPILOT_PROVIDER', '', type === 'anthropic' ? 'messages' : 'chat'),
      modelName: 'COPILOT_MODEL'
    })
  }
  if (agent === 'aider') {
    entries.push(
      {
        ...binding('AIDER_OPENAI', providers.openai.base),
        baseName: 'AIDER_OPENAI_API_BASE',
        modelName: 'AIDER_MODEL'
      },
      {
        ...binding('AIDER_ANTHROPIC', providers.anthropic.base, 'messages'),
        modelName: 'AIDER_MODEL'
      }
    )
  }
  return entries
}

export function scopedModelConnection(
  agent: TuiAgent,
  env: Readonly<Record<string, string>>,
  model: string
): ReviewConnection | undefined {
  const entries = providerBindings(agent, env)
  const matches = entries.filter(({ keyName }) => Object.hasOwn(env, keyName))
  if (matches.length === 0) {
    if (entries.some(({ baseName }) => env[baseName]) || env.OPENAI_API_BASE) {
      throw new Error('An endpoint cannot borrow a key from another source.')
    }
    return undefined
  }
  let [entry] = matches
  const agentModel =
    agent === 'aider' ? env.AIDER_MODEL : agent === 'copilot' ? env.COPILOT_MODEL : undefined
  if (
    matches.length !== 1 ||
    (env[entry.modelName] && env[entry.modelName] !== model) ||
    (agentModel && agentModel !== model)
  ) {
    throw new Error('Ambiguous model connection.')
  }
  if (agent === 'dsh' && entry === providers.deepseek) {
    entry = binding('DEEPSEEK', 'https://api.deepseek.com/anthropic', 'messages')
  }
  const aliases = [entry.baseName]
  if (entry === providers.openai) {
    aliases.push('OPENAI_API_BASE')
    if (agent === 'aider') {
      aliases.push('AIDER_OPENAI_API_BASE')
    }
  }
  const bases = new Set(aliases.filter((key) => Object.hasOwn(env, key)).map((key) => env[key]))
  if (
    bases.size > 1 ||
    (env.OPENAI_API_BASE && !aliases.includes('OPENAI_API_BASE')) ||
    entries.some(({ baseName }) => env[baseName] && !aliases.includes(baseName))
  ) {
    throw new Error('Conflicting provider endpoints.')
  }
  return {
    protocol: entry.protocol,
    base: reviewBase(entry.protocol, [...bases][0] ?? entry.base),
    key: env[entry.keyName],
    model
  }
}
