import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import {
  parseBunAotRolloutPolicy,
  type BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import { ReleaseAssetPolicyLiveUpdater } from './release-asset-policy-live-update'

it.each(['stop', 'restart'])('discards the old cache comparison on %s', async (action) => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'policy-refresh-'))
  const path = join(userDataPath, 'policy.json')
  const cached = '{"revision":3,"killSwitch":true}'
  const incoming = '{"revision":4,"killSwitch":false}'
  const published: number[] = []
  let restarted: Promise<void> | undefined
  let requests = 0
  const updater = new ReleaseAssetPolicyLiveUpdater<BunAotRolloutPolicy>(
    {
      name: 'policy',
      releaseTag: 'test',
      assetName: 'policy.json',
      maxBytes: 8192,
      parse(text) {
        if (text === incoming) {
          queueMicrotask(() => {
            updater.stop()
            if (action === 'restart') {
              restarted = updater.start()
            }
          })
        }
        return parseBunAotRolloutPolicy(text)
      }
    },
    {
      isPackaged: true,
      userDataPath,
      appVersion: '1.4.315',
      fetch: async () => new Response(requests++ === 0 ? incoming : cached),
      onFetched: (policy) => published.push(policy.revision)
    }
  )
  try {
    await writeFile(path, cached)
    await Promise.all([updater.start(), updater.refresh()])
    await restarted
    expect(published).toEqual(action === 'restart' ? [3] : [])
    expect(await readFile(path, 'utf8')).toBe(cached)
  } finally {
    updater.stop()
    await rm(userDataPath, { recursive: true, force: true })
  }
})
