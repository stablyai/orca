import { expect, it, vi } from 'vitest'
import type { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'

const gh = vi.hoisted(() => vi.fn<typeof ghExecFileAsync>())
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: gh }))

import { listGhAccountBindingInventory } from './gh-account-binding-inventory'

it('keeps a keyring login bindable when gh also lists it under an env token', async () => {
  for (const [host, envToken] of [
    ['github.com', 'GH_TOKEN'],
    ['ghe.corp.example', 'GH_ENTERPRISE_TOKEN']
  ]) {
    // gh auth status prints the env-token credential first, then the host's keyring users.
    const status = [
      host,
      `  ✓ Logged in to ${host} account alice (${envToken})`,
      '  - Active account: true',
      "  - Token scopes: 'project', 'read:org', 'repo'",
      '',
      `  ✓ Logged in to ${host} account alice (keyring)`,
      '  - Active account: false',
      "  - Token scopes: 'project', 'read:org', 'repo'"
    ].join('\n')
    gh.mockImplementation(async (args) =>
      args[1] === 'status'
        ? { stdout: status, stderr: '' }
        : { stdout: '  -u, --user string   The account to output the token for', stderr: '' }
    )

    const inventory = await listGhAccountBindingInventory({}, { requiredHost: host })

    expect(inventory.accounts).toEqual([
      expect.objectContaining({ host, user: 'alice', source: 'keyring' })
    ])
  }
})
