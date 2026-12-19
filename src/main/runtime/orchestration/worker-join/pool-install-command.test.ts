import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { JoinablePool } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { renderPoolInstallCommand } from './pool-install-command'

const pool: JoinablePool = {
  name: 'gpu',
  maxMembers: 3,
  memberMaxWorkers: null,
  accepts: ['light', 'heavy'],
  labels: {},
  trust: 'restricted',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 0 },
  image: `registry.example.com/orca/worker@sha256:${'a'.repeat(64)}`,
  namespace: 'workers',
  persistentStorage: false,
  storageClass: null,
  storageGib: 20,
  createdAt: '2026-12-01T00:00:00.000Z'
}
const coordinator = { addresses: ['10.0.0.5'], port: 6768, publicKeyB64: 'a+b/c=' }
const chart = {
  ref: 'oci://registry.example.com/charts/orca-worker-pool',
  version: '1.2.3',
  source: 'setting' as const
}

describe.skipIf(process.platform === 'win32')('pool install command', () => {
  it('reaches helm as one word per flag, the link unsplit, whatever the link holds', () => {
    const link = `orca://join?x=it's,$(touch /tmp/x)\\n"`
    const command = renderPoolInstallCommand(pool, coordinator, chart, link)
    // The shell parses the copied text; printf stands in for helm and prints each argument.
    const args = execFileSync('sh', ['-c', command.replace(/^helm /, `printf '%s\\n' `)], {
      encoding: 'utf-8'
    }).split('\n')
    // One version, as the ref's tag: helm refuses a tag next to a different --version.
    expect(args.slice(0, 5)).toEqual([
      'upgrade',
      '--install',
      'gpu',
      `${chart.ref}:1.2.3`,
      '--namespace'
    ])
    expect(args).not.toContain('--version')
    // Helm's own unescaping of --set values: \, is a comma, \\ a backslash.
    const linkArg = args.find((a) => a.startsWith('join.link='))
    expect(linkArg?.slice('join.link='.length).replace(/\\(.)/g, '$1')).toBe(link)
    expect(args).toContain('persistence.enabled=false')
    expect(args).toContain('coordinator.publicKey=a+b/c=')
  })
})
