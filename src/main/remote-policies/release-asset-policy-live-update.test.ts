import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import {
  parseBunAotRolloutPolicy,
  type BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import { ReleaseAssetPolicyLiveUpdater } from './release-asset-policy-live-update'

it('does not publish or persist a refresh stopped during cache comparison', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'policy-refresh-'))
  const path = join(userDataPath, 'policy.json')
  const cached = '{"revision":3,"killSwitch":true}'
  const incoming = '{"revision":4,"killSwitch":false}'
  const published: number[] = []
  const updater = new ReleaseAssetPolicyLiveUpdater<BunAotRolloutPolicy>(
    {
      name: 'policy',
      releaseTag: 'test',
      assetName: 'policy.json',
      maxBytes: 8192,
      parse(text) {
        if (text === incoming) {
          queueMicrotask(() => updater.stop())
        }
        return parseBunAotRolloutPolicy(text)
      }
    },
    {
      isPackaged: true,
      userDataPath,
      appVersion: '1.4.315',
      fetch: async () => new Response(incoming),
      onFetched: (policy) => published.push(policy.revision)
    }
  )
  try {
    await writeFile(path, cached)
    await Promise.all([updater.start(), updater.refresh()])
    expect(published).toEqual([])
    expect(await readFile(path, 'utf8')).toBe(cached)
  } finally {
    updater.stop()
    await rm(userDataPath, { recursive: true, force: true })
  }
})
