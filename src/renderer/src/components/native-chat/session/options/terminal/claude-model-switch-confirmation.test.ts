import { afterEach, expect, it } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createClaudeModelSwitchConfirmationObserver } from './claude-model-switch-confirmation'

afterEach(() => replaceRuntimeEnvironmentRevisions([]))

it('refuses command readiness when the same terminal handle moves to a replacement machine', async () => {
  const host = { id: 'server', createdAt: 1 }
  replaceRuntimeEnvironmentRevisions([host])
  const observer = createClaudeModelSwitchConfirmationObserver({
    ptyId: toRemoteRuntimePtyId('term_123', host.id),
    expectedModelLabel: 'Sonnet'
  })
  replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })

  await expect(observer.ready).rejects.toThrow(/pairing changed/)
  await expect(observer.result).resolves.toBe('unknown')
})
