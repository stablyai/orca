import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import type { JoinablePool } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { buildPoolBundle, resolvePoolChartDir } from './pool-chart-bundle'

const SECRET = 'S3cr3tJoinSecretValueThatMustOnlyBeInTheSecret_x'
const LINK = `orca://join?code=${Buffer.from(SECRET).toString('base64url')}`

const pool: JoinablePool = {
  name: 'gpu',
  maxMembers: 3,
  memberMaxWorkers: 2,
  accepts: ['light'],
  labels: {},
  trust: 'none',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 0 },
  image: `registry.example.com/orca/worker@sha256:${'a'.repeat(64)}`,
  namespace: 'workers',
  storageClass: 'fast',
  storageGib: 30,
  createdAt: '2026-12-01T00:00:00.000Z'
}

function untar(tgz: Buffer): Map<string, { mode: number; content: string }> {
  const tar = gunzipSync(tgz)
  const files = new Map<string, { mode: number; content: string }>()
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    const name = header.subarray(0, 100).toString('utf-8').replace(/\0.*$/s, '')
    if (!name) {
      break
    }
    const size = Number.parseInt(header.subarray(124, 136).toString('utf-8'), 8)
    const mode = Number.parseInt(header.subarray(100, 108).toString('utf-8'), 8)
    const content = tar.subarray(offset + 512, offset + 512 + size).toString('utf-8')
    files.set(name, { mode, content })
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

describe('joinable pool bundle', () => {
  it('puts the link only in the 0600 Secret and the pool values in the chart', async () => {
    const chartDir = await resolvePoolChartDir([
      join(process.cwd(), 'resources', 'fleet', 'worker-pool-chart')
    ])
    expect(chartDir).not.toBeNull()
    const bundle = await buildPoolBundle({
      pool,
      coordinator: { addresses: ['10.0.0.10'], port: 6768, publicKeyB64: 'K'.repeat(44) },
      link: LINK,
      managerLink: null,
      chartDir: chartDir ?? ''
    })
    expect(bundle.fileName).toBe('gpu-orca-workers-0.1.0.tgz')
    const files = untar(Buffer.from(bundle.base64, 'base64'))
    expect([...files.keys()].filter((name) => !name.endsWith('/')).sort()).toEqual([
      'gpu-orca-workers/README.md',
      'gpu-orca-workers/chart/.helmignore',
      'gpu-orca-workers/chart/Chart.yaml',
      'gpu-orca-workers/chart/templates/NOTES.txt',
      'gpu-orca-workers/chart/templates/_helpers.tpl',
      'gpu-orca-workers/chart/templates/join-secret.yaml',
      'gpu-orca-workers/chart/templates/manager.yaml',
      'gpu-orca-workers/chart/templates/networkpolicy.yaml',
      'gpu-orca-workers/chart/templates/pdb.yaml',
      'gpu-orca-workers/chart/templates/serviceaccount.yaml',
      'gpu-orca-workers/chart/templates/statefulset.yaml',
      'gpu-orca-workers/chart/values.yaml',
      'gpu-orca-workers/join-secret.yaml'
    ])
    for (const [name, file] of files) {
      const holdsLink = file.content.includes(SECRET) || file.content.includes(LINK)
      expect([name, holdsLink]).toEqual([name, name === 'gpu-orca-workers/join-secret.yaml'])
    }
    const secretFile = files.get('gpu-orca-workers/join-secret.yaml')
    expect(secretFile?.mode).toBe(0o600)
    expect(secretFile?.content).toContain(LINK)

    const values: unknown = parse(files.get('gpu-orca-workers/chart/values.yaml')?.content ?? '')
    expect(values).toMatchObject({
      coordinator: { address: '10.0.0.10', port: 6768, publicKey: 'K'.repeat(44) },
      pool: { name: 'gpu' },
      replicas: 3,
      image: { repository: 'registry.example.com/orca/worker', digest: `sha256:${'a'.repeat(64)}` },
      join: { existingSecret: 'gpu-join', key: 'link' },
      resources: { requests: { cpu: '2', memory: '4096Mi' }, limits: { memory: '4096Mi' } },
      persistence: { storageClass: 'fast', size: '30Gi' }
    })
  })
})
