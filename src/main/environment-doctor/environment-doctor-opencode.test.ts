import { describe, expect, it, vi } from 'vitest'
import type { EnvironmentDoctorDeps } from './environment-doctor-check'
import { checkOpenCodeLocalModel, parseOpenCodeLocalModel } from './environment-doctor-opencode'

// Trimmed `opencode debug config` output from OpenCode 1.19.6 with a local vLLM provider.
const config = (apiKey?: string): string =>
  JSON.stringify({
    model: 'local/qwen-3b',
    provider: {
      local: {
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: 'http://127.0.0.1:18000/v1/', ...(apiKey ? { apiKey } : {}) },
        models: { 'qwen-3b': { limit: { context: 24576, output: 4096 } } }
      }
    },
    agent: {}
  })

function depsFor(stdout: string, body: unknown): EnvironmentDoctorDeps {
  const done = { code: 0, stdout: '', stderr: '', timedOut: false }
  return {
    platform: 'linux',
    prepare: async () => {},
    run: vi.fn(async () => ({ ...done, stdout })),
    findCommands: async () => new Set<string>(),
    detectAgents: async () => [],
    readFile: async () => null,
    exists: async () => false,
    isDirectory: async () => true,
    freeBytes: async () => null,
    fetchJson: vi.fn(async () => ({ status: 200, body })),
    runSetupScript: async () => done
  }
}

describe('parseOpenCodeLocalModel', () => {
  it('reads the effective OpenAI-compatible model and skips other providers', () => {
    expect(parseOpenCodeLocalModel(config())).toEqual({
      providerID: 'local',
      modelID: 'qwen-3b',
      baseURL: 'http://127.0.0.1:18000/v1',
      contextLimit: 24576
    })
    expect(
      parseOpenCodeLocalModel(JSON.stringify({ model: 'anthropic/claude', provider: {} }))
    ).toBeNull()
  })
})

describe('checkOpenCodeLocalModel', () => {
  it('sends a literal key only to the provider baseURL and never echoes it', async () => {
    const deps = depsFor(config('sk-local-secret'), { data: [{ id: 'other' }] })
    const checks = await checkOpenCodeLocalModel('/repo', deps)
    expect(deps.fetchJson).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:18000/v1/models', {
      headers: { Authorization: 'Bearer sk-local-secret' },
      timeoutMs: expect.any(Number)
    })
    expect(JSON.stringify(checks)).not.toContain('sk-local-secret')
    expect(checks[0]).toMatchObject({ status: 'warn', id: 'agent.opencode' })

    const templated = depsFor(config('{env:LOCAL_KEY}'), { data: [{ id: 'qwen-3b' }] })
    await checkOpenCodeLocalModel('/repo', templated)
    expect(templated.fetchJson).toHaveBeenCalledWith(expect.any(String), {
      headers: {},
      timeoutMs: expect.any(Number)
    })
  })

  it('warns when the server serves a shorter context than OpenCode allows', async () => {
    const short = depsFor(config(), { data: [{ id: 'qwen-3b', max_model_len: 4096 }] })
    expect((await checkOpenCodeLocalModel('/repo', short))[0]).toMatchObject({ status: 'warn' })
    const fits = depsFor(config(), { data: [{ id: 'qwen-3b', max_model_len: 32768 }] })
    expect((await checkOpenCodeLocalModel('/repo', fits))[0]).toMatchObject({ status: 'pass' })
  })
})
