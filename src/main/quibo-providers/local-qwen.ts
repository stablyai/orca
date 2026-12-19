import { isRecord } from '../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { QuiboProviderStatus } from '../../shared/quibo-provider-status'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'

// Ollama's OpenAI-compatible endpoint; override for LM Studio, vLLM or llama.cpp.
const DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1'

export async function probeLocalQwen(
  env: NodeJS.ProcessEnv = process.env
): Promise<QuiboProviderStatus['qwen']> {
  const baseUrl = readEnvironmentVariable(env, 'QUIBO_QWEN_BASE_URL')?.trim() || DEFAULT_BASE_URL
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      signal: AbortSignal.timeout(1500),
      redirect: 'error'
    })
    if (!response.ok) {
      return { state: 'unreachable', model: null }
    }
    const body: unknown = await response.json()
    const entries: unknown[] = isRecord(body) && Array.isArray(body.data) ? body.data : []
    const model = entries
      .map((entry) => (isRecord(entry) ? entry.id : undefined))
      .find((id): id is string => typeof id === 'string' && /qwen/i.test(id))
    return model
      ? { state: 'ready', model: model.slice(0, 80) }
      : { state: 'no-model', model: null }
  } catch {
    return { state: 'unreachable', model: null }
  }
}
