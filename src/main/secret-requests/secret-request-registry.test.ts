import { describe, expect, it, vi } from 'vitest'
import { SecretRequestRegistry } from './secret-request-registry'

const target = { scope: 'project', projectId: 'acme-web', keptIn: 'acme-web' } as const

describe('SecretRequestRegistry', () => {
  it('keeps one answer when the desktop and the phone provide at once', async () => {
    let finish: (file: string) => void = () => {}
    const deliver = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)))
    const registry = new SecretRequestRegistry(deliver)
    const { requestId, claim } = registry.create({
      name: 'NPM_TOKEN',
      why: 'Publish acme-web',
      target,
      ttlMs: 60_000
    })
    const waiting = registry.wait(requestId, claim, 60_000)

    const first = registry.respond(requestId, { decision: 'provide', value: 'tok-desktop' })
    await expect(
      registry.respond(requestId, { decision: 'provide', value: 'tok-phone' })
    ).rejects.toThrow('secret_request_closed')
    registry.cancel(requestId, claim)
    finish('/private/sr-file')

    await expect(first).resolves.toBe('provided')
    await expect(waiting).resolves.toEqual({ state: 'provided', file: '/private/sr-file' })
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('refuses a wait without the claim it gave the requester', async () => {
    const registry = new SecretRequestRegistry(async () => '/private/sr-file')
    const { requestId } = registry.create({
      name: 'DEPLOY_KEY',
      why: 'Deploy to ci-pool',
      target: { scope: 'once' },
      ttlMs: 60_000
    })

    await expect(registry.wait(requestId, 'not-the-claim', 1_000)).rejects.toThrow(
      'secret_request_not_found'
    )
  })
})
