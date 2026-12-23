import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { ACP_UNSENT_PROMPT, AcpPromptRequest } from './acp-prompt-request'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const answer = { stopReason: 'end_turn' } as const

it('waits for the agent to stop streaming, then resumes before its prompt goes out', async () => {
  const log: string[] = []
  let streaming = true
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => {
    log.push('pause')
    return {
      idle: async () => !streaming,
      resume: async () => void log.push('resume')
    }
  }
  const pending = prompts.run(async () => {
    log.push('prompt')
    return answer
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(log).toEqual(['pause'])
  streaming = false
  await vi.advanceTimersByTimeAsync(500)
  await expect(pending).resolves.toEqual(answer)
  expect(log).toEqual(['pause', 'resume', 'prompt'])
})

it('ends a prompt waiting for room as unsent, awaiting the resume, without sending it', async () => {
  const log: string[] = []
  const resumed = Promise.withResolvers<void>()
  const idle = Promise.withResolvers<boolean>()
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => {
    log.push('pause')
    return {
      idle: () => idle.promise,
      resume: () => {
        log.push('resume')
        return resumed.promise
      }
    }
  }
  const pending = prompts.run(async () => {
    log.push('prompt')
    return answer
  })
  await vi.advanceTimersByTimeAsync(0)
  let withdrawn = false
  const closing = prompts.withdraw()?.then(() => {
    withdrawn = true
  })
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  expect(log).toEqual(['pause', 'resume'])
  expect(withdrawn).toBe(false)
  resumed.resolve()
  await closing
  expect(withdrawn).toBe(true)
})

it('leaves work paused when a person stops a prompt still waiting for room', async () => {
  const log: string[] = []
  const idle = Promise.withResolvers<boolean>()
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => {
    log.push('pause')
    return {
      idle: () => idle.promise,
      resume: async () => void log.push('resume')
    }
  }
  const pending = prompts.run(async () => {
    log.push('prompt')
    return answer
  })
  await vi.advanceTimersByTimeAsync(0)
  await prompts.stop()
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  expect(log).toEqual(['pause'])
})

it('keeps work paused when a stop follows a cancel that already aborted the wait', async () => {
  const log: string[] = []
  const room = Promise.withResolvers<{
    idle: () => Promise<boolean>
    resume: () => Promise<void>
  }>()
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = () => room.promise
  const pending = prompts.run(async () => {
    log.push('prompt')
    return answer
  })
  await vi.advanceTimersByTimeAsync(0)
  prompts.cancel()
  await prompts.stop()
  room.resolve({
    idle: async () => true,
    resume: async () => void log.push('resume')
  })
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  expect(log).toEqual([])
})

it('does not wait for an answer already on the wire when closed', async () => {
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => ({
    idle: async () => true,
    resume: async () => {}
  })
  const started = Promise.withResolvers<void>()
  const result = Promise.withResolvers<typeof answer>()
  const pending = prompts.run(async () => {
    started.resolve()
    return result.promise
  })
  await started.promise
  await vi.advanceTimersByTimeAsync(0)
  expect(prompts.withdraw()).toBeUndefined()
  result.resolve(answer)
  await expect(pending).resolves.toEqual(answer)
})
