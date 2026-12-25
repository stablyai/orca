import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcRequest } from '../../core'
import type { LegacyCompatibilityAuthority } from './orchestration-legacy-authority'
import { handleLegacyCheck } from './orchestration-legacy-mail'

// The CLI acknowledges whatever page comes back, so the principal's own page must not answer for another mailbox.
it.each([{ run: 'run_a' }, { dispatch: 'ctx_a' }])(
  'leaves a check that names its mailbox to the ordinary route: %o',
  async (named) => {
    const params = { terminal: 'term_worker', ...named }
    const request: RpcRequest = {
      id: 'rpc_1',
      authToken: 'token',
      method: 'orchestration.check',
      params
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a named check returns before any runtime use.
    const runtime = {} as OrcaRuntimeService
    const resolveCheckPrincipal = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the principal lookup could be read.
    const authority = { resolveCheckPrincipal } as unknown as LegacyCompatibilityAuthority

    await expect(
      handleLegacyCheck({ runtime, authority, request, params })
    ).resolves.toBeUndefined()
    expect(resolveCheckPrincipal).not.toHaveBeenCalled()
  }
)
