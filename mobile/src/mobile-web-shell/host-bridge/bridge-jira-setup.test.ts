import { expect, it } from 'vitest'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../bridge/test-support/bridge-port-pair-test-harness'

it('refuses before the verdict hold, then issues fresh authority after replacement', async () => {
  let current = true
  let verdict = true
  const authority = () => (current && verdict ? 'fake-route' : null)
  const first = createFakeBridgePortPair({
    readJiraRouteAuthority: authority,
    readHostStatus: () => (verdict ? {} : null)
  })
  let replacement: typeof first | undefined
  try {
    await first.flush()
    const stamp = first.client.getShellSession()?.jiraSetupStamp
    expect(stamp).toEqual(expect.any(String))
    const changes: (string | null | undefined)[] = []
    const stop = first.client.onJiraSetupStampChange(() => {
      changes.push(first.client.getJiraSetupStamp?.())
    })
    verdict = false
    const refused = first.client.sendRequest(
      'jira.connect',
      { siteUrl: 'https://fake.invalid' },
      {
        envelope: { jiraSetupStamp: stamp! }
      }
    )
    await first.flush()
    await expect(Promise.race([refused, Promise.resolve('pending')])).resolves.toMatchObject({
      ok: false,
      error: { data: { jiraSetup: 'not-dispatched' } }
    })
    first.host.publishHostStatus()
    await first.flush()
    expect(changes).toEqual([null])
    verdict = true
    first.host.publishHostStatus()
    await first.flush()
    expect(changes).toEqual([null, expect.any(String)])
    expect(changes[1]).not.toBe(stamp)
    stop()
    expect(first.rpc.requests).toHaveLength(0)

    current = false
    replacement = createFakeBridgePortPair({
      sessionEstablished: true,
      readJiraRouteAuthority: () => 'fake-route'
    })
    await replacement.flush()
    const next = replacement.client.getShellSession()?.jiraSetupStamp
    expect(next).toEqual(expect.any(String))
    expect(next).not.toBe(stamp)
    const old = replacement.client.sendRequest(
      'jira.connect',
      { siteUrl: 'https://fake.invalid' },
      {
        envelope: { jiraSetupStamp: stamp! }
      }
    )
    await replacement.flush()
    await expect(old).resolves.toMatchObject({ ok: false })
    expect(replacement.rpc.requests).toHaveLength(0)

    const live = replacement.client.sendRequest(
      'jira.connect',
      { siteUrl: 'https://fake.invalid' },
      {
        envelope: { jiraSetupStamp: next! }
      }
    )
    await replacement.flush()
    expect(replacement.rpc.requests).toHaveLength(1)
    replacement.rpc.requests[0]!.resolve({ id: 'fake-response', ok: true, result: { ok: true } })
    await replacement.flush()
    await expect(live).resolves.toMatchObject({ ok: true })
  } finally {
    await disposeBridgePortPair(first)
    if (replacement) {
      await disposeBridgePortPair(replacement)
    }
  }
})
