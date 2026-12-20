import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { aiVaultSessionListArgs } from './ai-vault-session-list-request'

const request = {
  scopePaths: [],
  executionHostScope: toRuntimeExecutionHostId('relayed-wsl:windows:wsl%3Aubuntu'),
  sessionLimit: 250 as const
}

// QA: a person's Refresh or host pick on an idle-stopped relayed host was refused. Their list
// carries wake to main; a poll carries background; a caller that says neither carries neither.
describe('aiVaultSessionListArgs wake intent', () => {
  it('asks main to wake the host for a person’s list', () => {
    const args = aiVaultSessionListArgs(request, { poll: false, requestToken: 't' })
    expect(args.wake).toBe(true)
    expect(args.background).toBeUndefined()
  })

  it('tags a poll background, never wake', () => {
    const args = aiVaultSessionListArgs(request, { poll: true, requestToken: 't' })
    expect(args.background).toBe(true)
    expect(args.wake).toBeUndefined()
  })

  it('tags neither for a caller that says neither', () => {
    const args = aiVaultSessionListArgs(request, { requestToken: 't' })
    expect(args.background).toBeUndefined()
    expect(args.wake).toBeUndefined()
  })
})
