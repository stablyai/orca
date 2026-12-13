import { describe, expect, it, vi } from 'vitest'
import type { EnvironmentDoctorDeps } from './environment-doctor-check'
import { checkOpenCodeLocalModel, parseOpenCodeLocalModel } from './environment-doctor-opencode'

// Trimmed `opencode debug config` output from OpenCode 1.19.6, which prints every apiKey as "***".
const config = (model: Record<string, unknown> = {}): string =>
  JSON.stringify({
    model: 'local/friendly',
    provider: {
      local: {
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: 'http://127.0.0.1:18000/v1/', apiKey: '***' },
        models: { friendly: { limit: { context: 24576, output: 4096 }, ...model } }
      }
    },
    agent: {}
  })

function depsFor(stdout: string, status: number, body: unknown): EnvironmentDoctorDeps {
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
    fetchJson: vi.fn(async () => ({ status, body })),
    runSetupScript: async () => done
  }
}

describe('parseOpenCodeLocalModel', () => {
  it('reads the effective OpenAI-compatible model and skips other providers', () => {
    expect(parseOpenCodeLocalModel(config({ id: 'Qwen/Qwen3' }))).toEqual({
      providerID: 'local',
      modelID: 'friendly',
      apiModelID: 'Qwen/Qwen3',
      baseURL: 'http://127.0.0.1:18000/v1',
      contextLimit: 24576
    })
    expect(
      parseOpenCodeLocalModel(JSON.stringify({ model: 'anthropic/claude', provider: {} }))
    ).toBeNull()
  })
})

describe('checkOpenCodeLocalModel', () => {
  it('never sends credentials from the config to the model server', async () => {
    const deps = depsFor(config(), 401, null)
    const checks = await checkOpenCodeLocalModel('/repo', deps)
    expect(deps.fetchJson).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:18000/v1/models', {
      timeoutMs: expect.any(Number)
    })
    expect(checks[0]).toMatchObject({ status: 'warn', id: 'agent.opencode' })
  })

  it('matches the served ID against the model id and compares the context', async () => {
    const served = (len: number) => ({ data: [{ id: 'Qwen/Qwen3', max_model_len: len }] })
    const short = depsFor(config({ id: 'Qwen/Qwen3' }), 200, served(4096))
    expect((await checkOpenCodeLocalModel('/repo', short))[0]).toMatchObject({ status: 'warn' })
    const fits = depsFor(config({ id: 'Qwen/Qwen3' }), 200, served(32768))
    expect((await checkOpenCodeLocalModel('/repo', fits))[0]).toMatchObject({ status: 'pass' })
  })
})
