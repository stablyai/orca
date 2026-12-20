import { describe, expect, it, vi } from 'vitest'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import type { RpcContext } from '../../core'
import { SKILL_METHODS } from './skills'

const installMethod = SKILL_METHODS.find((method) => method.name === 'skills.install')

describe('skills.install cancelled result compatibility', () => {
  it('preserves status cancelled for Orca Web and downgrades it to failed for older clients', async () => {
    const cancelledResult = {
      status: 'cancelled' as const,
      failure: { code: 'skill-install-cancelled', message: 'cancelled' }
    }
    const installSharedSkillRequest = vi.fn(async () => cancelledResult)
    const runtime = { installSharedSkillRequest }
    const makeCtx = (clientCapabilities: readonly string[]): RpcContext =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: skills.install reads only runtime, signal, and clientCapabilities.
      ({
        runtime,
        signal: new AbortController().signal,
        clientCapabilities
      }) as unknown as RpcContext

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler forwards params untouched to installSharedSkillRequest.
    const params = {} as Parameters<NonNullable<typeof installMethod>['handler']>[0]

    await expect(
      installMethod!.handler(params, makeCtx(WEB_RUNTIME_CLIENT_CAPABILITIES))
    ).resolves.toEqual(cancelledResult)
    await expect(installMethod!.handler(params, makeCtx([]))).resolves.toEqual({
      status: 'failed',
      errorCategory: 'skill-install-cancelled',
      failure: undefined
    })
  })
})
