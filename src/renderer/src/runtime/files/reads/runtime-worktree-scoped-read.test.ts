import { expect, it } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '../runtime-file-client-test-harness'
import { readWorktreeScopedText } from './runtime-file-read-client'

installRuntimeFileClientEnvironment()

it('refuses a compatible server that cannot prove canonical workspace containment', async () => {
  runtimeEnvironmentCall.mockResolvedValue({
    id: 'preview',
    ok: true,
    result: { content: 'CONFIG_DIR=/other', isBinary: false },
    _meta: { runtimeId: 'remote-runtime' }
  })
  await expect(
    readWorktreeScopedText(
      {
        target: { kind: 'environment', environmentId: 'old-server' },
        worktreeId: 'wt',
        worktreePath: '/repo'
      },
      '/repo/env.sh'
    )
  ).rejects.toThrow()
})
