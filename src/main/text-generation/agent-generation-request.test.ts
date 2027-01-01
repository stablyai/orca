import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeSpawnedChild } from '#shared/__fixtures__/fake-spawned-child'
import { runGenerationRequest } from './agent-generation-request'
import { cancelLocalGeneration } from './execution/source-control-generation-lanes'
import type {
  CommitMessageGenerationTarget,
  SpawnSourceControlAgent
} from './source-control-text-generation-types'

it('rejects a prediction when Claude would save the conversation summary to history', async () => {
  const stderr = "error: unknown option '--no-session-persistence'"
  const result = await runGenerationRequest({
    params: { agentId: 'claude', model: 'haiku', thinkingLevel: 'low' },
    operation: 'prompt-suggestion',
    prompt: 'Conversation summary',
    target: {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async ({ args }) =>
        args.includes('--no-session-persistence')
          ? { exitCode: 1, stderr, stdout: '', timedOut: false }
          : { exitCode: 0, stdout: 'Run the checks.', stderr: '', timedOut: false }
    },
    spawnAgent: () => {
      throw new Error('remote targets never spawn locally')
    }
  })
  expect(result).toMatchObject({ success: false, failureOutput: { exitCode: 1 } })
})

describe('runGenerationRequest on a pre-dontAsk Claude CLI under an enterprise MCP config', () => {
  function enterpriseOldClaude() {
    const calls: string[][] = []
    const target: CommitMessageGenerationTarget = {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async (plan) => {
        calls.push(plan.args)
        const refusal = plan.args.includes('--strict-mcp-config')
          ? 'You cannot use --strict-mcp-config when an enterprise MCP config is present'
          : plan.args.includes('dontAsk')
            ? "error: option '--permission-mode <mode>' argument 'dontAsk' is invalid."
            : null
        return refusal
          ? { stdout: '', stderr: refusal, exitCode: 1, timedOut: false }
          : { stdout: 'Cleaned.', stderr: '', exitCode: 0, timedOut: false }
      }
    }
    return { calls, target }
  }

  it('stops tool-free dictation cleanup with a coded failure instead of loading MCP tools', async () => {
    const cli = enterpriseOldClaude()
    const result = await runGenerationRequest({
      params: { agentId: 'claude', model: 'haiku' },
      prompt: 'Clean this up.',
      target: cli.target,
      operation: 'dictation-cleanup',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(result).toMatchObject({ success: false, errorCode: 'claudeCliCannotRunToolFree' })
    expect(cli.calls).toHaveLength(2)
  })
})

describe('runGenerationRequest for Codex with custom model providers', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  function makeCodexHome(configToml: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-codex-provider-'))
    tempDirs.push(dir)
    writeFileSync(join(dir, 'config.toml'), configToml, 'utf8')
    return dir
  }

  function fakeLocalCodexSpawner(): {
    execCalls: string[][]
    spawnAgent: SpawnSourceControlAgent
  } {
    const execCalls: string[][] = []
    const spawnAgent: SpawnSourceControlAgent = ({ args }) => {
      const child = createFakeSpawnedChild()
      queueMicrotask(() => {
        if (args.includes('mcp') && args.includes('list')) {
          child.stdout.emit('data', Buffer.from('[]'))
        } else {
          execCalls.push([...args])
          child.stdout.emit('data', Buffer.from('Fix provider routing\n'))
        }
        child.emit('close', 0)
      })
      return child
    }
    return { execCalls, spawnAgent }
  }

  it('omits Orca default --model and effort when CODEX_HOME/config.toml sets a non-OpenAI model_provider, while preserving explicit picks and recipes', async () => {
    const customHome = makeCodexHome(
      'model_provider = "custom"\nmodel = "gpt-6.3-astra"\n\n[model_providers.custom]\nbase_url = "https://proxy.example/v1"\n'
    )
    const openaiHome = makeCodexHome('model_provider = "openai"\nmodel = "gpt-5.4"\n')
    const profileHome = makeCodexHome(
      'profile = "gateway"\n\n[profiles.gateway]\nmodel_provider = "custom"\nmodel = "gpt-6-luna"\n'
    )

    // 1. Default Orca model + custom provider -> omits --model and default reasoning effort
    const customRun = fakeLocalCodexSpawner()
    const customResult = await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true,
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: customHome, env: { CODEX_HOME: customHome } },
      operation: 'conversation-name',
      spawnAgent: customRun.spawnAgent
    })
    expect(customResult.success).toBe(true)
    expect(customRun.execCalls).toHaveLength(1)
    expect(customRun.execCalls[0]).not.toContain('--model')
    expect(customRun.execCalls[0]).not.toContain('model_reasoning_effort=low')

    // An effort the user picked stays while the model comes from config.toml
    const effortRun = fakeLocalCodexSpawner()
    await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'medium',
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: customHome, env: { CODEX_HOME: customHome } },
      operation: 'conversation-name',
      spawnAgent: effortRun.spawnAgent
    })
    expect(effortRun.execCalls[0]).not.toContain('--model')
    expect(effortRun.execCalls[0]).toContain('model_reasoning_effort=medium')

    // 2. Profile-scoped custom provider also omits Orca's hardcoded default
    const profileRun = fakeLocalCodexSpawner()
    await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true,
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: profileHome, env: { CODEX_HOME: profileHome } },
      operation: 'conversation-name',
      spawnAgent: profileRun.spawnAgent
    })
    expect(profileRun.execCalls[0]).not.toContain('--model')

    // A dotted override outranks the active profile's provider in config.toml
    const dottedRun = fakeLocalCodexSpawner()
    await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true,
        agentArgs: '-c profiles.gateway.model_provider=openai',
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: profileHome, env: { CODEX_HOME: profileHome } },
      operation: 'conversation-name',
      spawnAgent: dottedRun.spawnAgent
    })
    expect(dottedRun.execCalls[0]).toContain('gpt-5.6-terra')

    // 3. Explicit user model pick (usesOrcaDefaultModel absent) still passes --model
    const explicitRun = fakeLocalCodexSpawner()
    await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-6-luna',
        thinkingLevel: 'low',
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: customHome, env: { CODEX_HOME: customHome } },
      operation: 'conversation-name',
      spawnAgent: explicitRun.spawnAgent
    })
    expect(explicitRun.execCalls[0]).toContain('--model')
    expect(explicitRun.execCalls[0]).toContain('gpt-6-luna')

    // 4. Recipe --model override is preserved even when usesOrcaDefaultModel is true
    const recipeRun = fakeLocalCodexSpawner()
    await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true,
        agentArgs: '--model gpt-6-luna -c model_reasoning_effort=minimal',
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: customHome, env: { CODEX_HOME: customHome } },
      operation: 'conversation-name',
      spawnAgent: recipeRun.spawnAgent
    })
    expect(recipeRun.execCalls[0]).toContain('--model')
    expect(recipeRun.execCalls[0]).toContain('gpt-6-luna')
    expect(recipeRun.execCalls[0]).toContain('model_reasoning_effort=minimal')

    // 5. Standard OpenAI provider keeps Orca's fast default --model
    const openaiRun = fakeLocalCodexSpawner()
    await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true,
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: openaiHome, env: { CODEX_HOME: openaiHome } },
      operation: 'conversation-name',
      spawnAgent: openaiRun.spawnAgent
    })
    expect(openaiRun.execCalls[0]).toContain('--model')
    expect(openaiRun.execCalls[0]).toContain('gpt-5.6-terra')
  })

  it('retries once without Orca default --model when a remote gateway answers with no available upstream candidate, without retrying explicit picks or generic 503s', async () => {
    const retryCalls: string[][] = []
    const retryTarget: CommitMessageGenerationTarget = {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async (plan) => {
        retryCalls.push([...plan.args])
        return plan.args.includes('gpt-5.6-terra')
          ? {
              stdout: '',
              stderr:
                'ERROR: unexpected status 503 Service Unavailable: {"error":{"message":"No available upstream candidate"}}\n',
              exitCode: 1,
              timedOut: false
            }
          : { stdout: 'Gateway title\n', stderr: '', exitCode: 0, timedOut: false }
      }
    }
    const retried = await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true
      },
      prompt: 'Name this chat.',
      target: retryTarget,
      operation: 'conversation-name',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(retried).toMatchObject({ success: true, rawOutput: 'Gateway title' })
    expect(retryCalls).toHaveLength(2)
    expect(retryCalls[0]).toContain('gpt-5.6-terra')
    expect(retryCalls[1]).not.toContain('--model')
    expect(retryCalls[1]).not.toContain('model_reasoning_effort=low')

    // Explicit user model pick does not blindly retry on an unrouted 503 without model name
    const explicitCalls: string[][] = []
    const explicitResult = await runGenerationRequest({
      params: { agentId: 'codex', model: 'gpt-6-luna', thinkingLevel: 'low' },
      prompt: 'Name this chat.',
      target: {
        kind: 'remote',
        cwd: '/repo',
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          explicitCalls.push([...plan.args])
          return {
            stdout: '',
            stderr:
              'ERROR: unexpected status 503 Service Unavailable: No available upstream candidate\n',
            exitCode: 1,
            timedOut: false
          }
        }
      },
      operation: 'conversation-name',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(explicitResult.success).toBe(false)
    expect(explicitCalls).toHaveLength(1)

    // Generic 503 without model-routing signal does not retry even for Orca default model
    const genericCalls: string[][] = []
    const genericResult = await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true
      },
      prompt: 'Name this chat.',
      target: {
        kind: 'remote',
        cwd: '/repo',
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          genericCalls.push([...plan.args])
          return {
            stdout: '',
            stderr: 'ERROR: unexpected status 503 Service Unavailable\n',
            exitCode: 1,
            timedOut: false
          }
        }
      },
      operation: 'conversation-name',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(genericResult.success).toBe(false)
    expect(genericCalls).toHaveLength(1)

    // CLI -c model_provider=custom omits Orca's default model upfront even on remote targets
    const cliProviderCalls: string[][] = []
    const cliProviderResult = await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true,
        agentArgs: '-c model_provider=custom'
      },
      prompt: 'Name this chat.',
      target: {
        kind: 'remote',
        cwd: '/repo',
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          cliProviderCalls.push([...plan.args])
          return { stdout: 'Custom remote title\n', stderr: '', exitCode: 0, timedOut: false }
        }
      },
      operation: 'conversation-name',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(cliProviderResult).toMatchObject({ success: true, rawOutput: 'Custom remote title' })
    expect(cliProviderCalls).toHaveLength(1)
    expect(cliProviderCalls[0]).not.toContain('--model')
    expect(cliProviderCalls[0]).not.toContain('model_reasoning_effort=low')

    // If an unrouted-default retry also fails, preserve the rerun error instead of misreporting planModelUnavailable
    const bothFailedResult = await runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        thinkingLevel: 'low',
        usesOrcaDefaultEffort: true
      },
      prompt: 'Name this chat.',
      target: {
        kind: 'remote',
        cwd: '/repo',
        missingBinaryLocation: 'remote host',
        execute: async (plan) => ({
          stdout: '',
          stderr: plan.args.includes('--model')
            ? 'ERROR: unexpected status 503 Service Unavailable: No available upstream candidate\n'
            : 'ERROR: own model failed\n',
          exitCode: 1,
          timedOut: false
        })
      },
      operation: 'conversation-name',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(bothFailedResult.success).toBe(false)
    if (!bothFailedResult.success) {
      expect(bothFailedResult.errorCode).not.toBe('planModelUnavailable')
      expect(bothFailedResult.error).toContain('own model failed')
    }
  })

  it.each([
    [
      'a picked model named in an overload',
      { model: 'picked-model' },
      '503 Service Unavailable: capacity exceeded for picked-model'
    ],
    [
      'a picked model named in an outage',
      { model: 'picked-model' },
      '503 Service Unavailable: picked-model is temporarily unavailable'
    ],
    [
      'a recipe model without an upstream',
      { model: 'gpt-5.6-terra', usesOrcaDefaultModel: true, agentArgs: '--model recipe-model' },
      '503 Service Unavailable: No available upstream candidate'
    ],
    [
      'a recipe model with the same ID as the Orca default',
      { model: 'gpt-5.6-terra', usesOrcaDefaultModel: true, agentArgs: '--model gpt-5.6-terra' },
      '503 Service Unavailable: No available upstream candidate'
    ],
    [
      'an overload whose only refusal wording is the status line',
      { model: 'gpt-5.6-terra', usesOrcaDefaultModel: true },
      '503 Service Unavailable: overload for gpt-5.6-terra'
    ]
  ])('never swaps the model for %s', async (_name, params, error) => {
    const calls: string[][] = []
    const result = await runGenerationRequest({
      params: { agentId: 'codex', thinkingLevel: 'low', ...params },
      prompt: 'Name this chat.',
      target: {
        kind: 'remote',
        cwd: '/repo',
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          calls.push([...plan.args])
          return {
            stdout: '',
            stderr: `ERROR: unexpected status ${error}\n`,
            exitCode: 1,
            timedOut: false
          }
        }
      },
      operation: 'conversation-name',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(result.success).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('does not start Codex when a cancel arrives while config.toml is read', async () => {
    const home = makeCodexHome('model_provider = "custom"\n')
    const run = fakeLocalCodexSpawner()
    const pending = runGenerationRequest({
      params: {
        agentId: 'codex',
        model: 'gpt-5.6-terra',
        usesOrcaDefaultModel: true,
        agentCommandOverride: process.execPath
      },
      prompt: 'Name this chat.',
      target: { kind: 'local', cwd: home, env: { CODEX_HOME: home } },
      operation: 'conversation-name',
      spawnAgent: run.spawnAgent
    })
    // Microtasks alone finish the program lookup but never the file read.
    for (let tick = 0; tick < 50; tick += 1) {
      await Promise.resolve()
    }
    cancelLocalGeneration('conversation-name', home)
    expect(await pending).toMatchObject({ success: false, canceled: true })
    expect(run.execCalls).toHaveLength(0)
  })
})
