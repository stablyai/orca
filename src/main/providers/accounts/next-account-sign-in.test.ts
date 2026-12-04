import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { hasCodexSubscription } from './next-account-sign-in'

function subscription(workspaceAccountId: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email: 'work@example.test',
      'https://api.openai.com/auth': { workspace_account_id: workspaceAccountId }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: 'provider-a',
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

it.each(['provider-a', null])(
  'admits only the saved workspace when the saved provider ID is %s',
  async (providerAccountId) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-next-account-identity-'))
    installFakeAppEnvironment({ getPath: () => root })
    try {
      const account: CodexManagedAccount = {
        id: 'account-a',
        email: 'work@example.test',
        managedHomePath: createManagedAuth(root, 'account-a', subscription('workspace-expected')),
        providerAccountId,
        workspaceAccountId: 'workspace-expected',
        workspaceLabel: null,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
      await expect(hasCodexSubscription(account)).resolves.toBe(true)

      createManagedAuth(root, account.id, subscription('workspace-other'))
      await expect(hasCodexSubscription(account)).resolves.toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
