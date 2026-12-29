import { expect, it, vi } from 'vitest'
import { sendGuardedWorkerBrief } from './launched-agent-write-guard'

it('guards a brief retry past its send, and refuses its Enter once a stop began', async () => {
  const guard = { beforeWrite: async () => undefined, dispose: vi.fn() }
  const retry = Promise.withResolvers<void>()
  let takesBrief = true

  const beforeWrite = await sendGuardedWorkerBrief(
    guard,
    () => takesBrief,
    async (write) => {
      write.onHeldPromptRetry(retry.promise)
      return write.beforeWrite
    }
  )
  expect(guard.dispose).not.toHaveBeenCalled()
  await expect(beforeWrite('pty-1')).resolves.toBeUndefined()
  takesBrief = false
  await expect(beforeWrite('pty-1')).rejects.toThrow('request_aborted')

  retry.resolve()
  await vi.waitFor(() => expect(guard.dispose).toHaveBeenCalledOnce())
})
