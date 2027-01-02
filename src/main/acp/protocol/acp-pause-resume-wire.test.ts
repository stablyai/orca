import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { ACP_UNSENT_PROMPT, AcpPromptRequest, type AcpPausedWork } from './acp-prompt-request'
import { AcpRequestTimeoutError } from '../transport/acp-errors'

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
      confirmStopped: async () => !streaming,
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

it('does not send the message when its acknowledged pause cannot be restored', async () => {
  const wire: string[] = []
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => ({
    confirmStopped: async () => true,
    idle: async () => true,
    resume: async () => {
      wire.push('resume')
      throw new Error('goal resume refused')
    }
  })
  const pending = prompts.run(async () => {
    wire.push('prompt')
    return answer
  })
  await expect(pending).rejects.toThrow('The agent did not confirm that it resumed')
  expect(wire).toEqual(['resume'])
})

it('does not replay an unanswered resume when another message follows a withdrawal', async () => {
  const wire: string[] = []
  const resumed = Promise.withResolvers<void>()
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => ({
    confirmStopped: async () => false,
    idle: async () => false,
    resume: () => {
      wire.push('resume')
      return resumed.promise
    }
  })
  const send = async () => {
    wire.push('prompt')
    return answer
  }
  const withdrawn = prompts.run(send)
  await vi.advanceTimersByTimeAsync(0)
  prompts.cancel()
  await expect(withdrawn).resolves.toEqual(ACP_UNSENT_PROMPT)

  const next = prompts.run(send)
  const failure = expect(next).rejects.toThrow('It may still be paused')
  await vi.advanceTimersByTimeAsync(0)
  resumed.reject(new AcpRequestTimeoutError('_gjc/sdk/control', 30_000))
  await failure
  expect(wire).toEqual(['resume'])
})

it('does not send or blindly resume when the pause response is lost', async () => {
  const wire: string[] = []
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => {
    wire.push('pause')
    throw new Error('pause response lost')
  }
  const pending = prompts.run(async () => {
    wire.push('prompt')
    return answer
  })
  await expect(pending).rejects.toThrow('The agent did not confirm that it paused')
  expect(wire).toEqual(['pause'])
})

it('ends a prompt waiting for room as unsent, awaiting the resume, without sending it', async () => {
  const log: string[] = []
  const resumed = Promise.withResolvers<void>()
  const idle = Promise.withResolvers<boolean>()
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => {
    log.push('pause')
    return {
      confirmStopped: () => idle.promise,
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
      confirmStopped: () => idle.promise,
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

it('records skipped restoration when close seals before the paused work resumes', async () => {
  const wire: string[] = []
  const reported: unknown[] = []
  const idle = Promise.withResolvers<boolean>()
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.trackGoalStopRecovery(
    (recovery) => reported.push(recovery),
    undefined,
    async () => false
  )
  prompts.makeRoom = async () => {
    wire.push('pause')
    return {
      confirmStopped: async () => false,
      idle: () => idle.promise,
      resume: async () => void wire.push('resume')
    }
  }
  const pending = prompts.run(async () => {
    wire.push('prompt')
    return answer
  })
  await vi.advanceTimersByTimeAsync(0)
  prompts.cancel()
  prompts.sealRestoration()
  idle.resolve(false)
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  expect(wire).toEqual(['pause'])
  expect(reported).toHaveLength(1)
})

it('does not send a deferred resume after Stop overtakes its preflight', async () => {
  const preflight = Promise.withResolvers<void>()
  const enteringResume = Promise.withResolvers<void>()
  const wire: string[] = []
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => ({
    confirmStopped: async () => false,
    idle: async () => false,
    resume: async (mayResume) => {
      enteringResume.resolve()
      await preflight.promise
      if (mayResume()) {
        wire.push('resume')
      }
    }
  })
  const pending = prompts.run(async () => {
    wire.push('prompt')
    return answer
  })
  await vi.advanceTimersByTimeAsync(0)
  prompts.cancel()
  await enteringResume.promise
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  const stopping = prompts.stop()
  preflight.resolve()
  await stopping
  expect(wire).toEqual([])
})

it('keeps work paused when a stop follows a cancel that already aborted the wait', async () => {
  const log: string[] = []
  const room = Promise.withResolvers<AcpPausedWork>()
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
    confirmStopped: async () => true,
    idle: async () => true,
    resume: async () => void log.push('resume')
  })
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  expect(log).toEqual([])
})

it('does not wait for an answer already on the wire when closed', async () => {
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => ({
    confirmStopped: async () => true,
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

it('does not send a prompt pause after Stop overtakes its preflight', async () => {
  const preflight = Promise.withResolvers<void>()
  const enteringPause = Promise.withResolvers<void>()
  const wire: string[] = []
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async (mayPause) => {
    enteringPause.resolve()
    await preflight.promise
    if (!mayPause()) {
      return undefined
    }
    wire.push('pause')
    return {
      confirmStopped: async () => true,
      idle: async () => true,
      resume: async () => void wire.push('resume')
    }
  }
  const pending = prompts.run(async () => {
    wire.push('prompt')
    return answer
  })
  await enteringPause.promise
  await prompts.stop()
  preflight.resolve()
  await expect(pending).resolves.toEqual(ACP_UNSENT_PROMPT)
  expect(wire).toEqual([])
})
