import { describe, expect, it } from 'vitest'
import { codexModelProviderSkipsOpenAiAuth } from './codex-model-provider-config'

describe('codexModelProviderSkipsOpenAiAuth', () => {
  it.each([
    ['no provider', 'model = "gpt-5"\n', false],
    ['openai', 'model_provider = "openai"\n', false],
    ['built-in local provider', 'model_provider = "ollama"\n', true],
    [
      'custom provider omitting requires_openai_auth',
      'model_provider = "openrouter"\n\n[model_providers.openrouter]\nbase_url = "https://openrouter.ai/api/v1"\nenv_key = "OPENROUTER_API_KEY"\n',
      true
    ],
    [
      'custom provider requiring OpenAI auth',
      'model_provider = "proxy"\n\n[model_providers.proxy]\nbase_url = "https://proxy.example"\nrequires_openai_auth = true\n',
      false
    ],
    ['custom provider without a table', 'model_provider = "openrouter"\n', false],
    ['malformed config', 'model_provider = "openrouter"\n[model_providers.openrouter\n', false]
  ])('%s', (_name, config, expected) => {
    expect(codexModelProviderSkipsOpenAiAuth(config)).toBe(expected)
  })
})
