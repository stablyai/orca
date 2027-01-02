import { describe, expect, it } from 'vitest'
import {
  beginContainerCpuSample,
  computeContainerCpuUsagePercent,
  containerRuntimeBoundary,
  finishContainerCpuSample,
  guestRelativePath,
  mountRelativePath,
  parseCgroupMounts,
  parseCgroupV1Paths,
  parseCgroupV2Path,
  parseCpusetCpuCount,
  parseCpuMax,
  parseCpuStatUsageNanos,
  type ContainerCpuDeps,
  type ContainerCpuProbe
} from './container-cpu-usage'

const ROOT = '/sys/fs/cgroup'
const MOUNTINFO = `10 1 0:26 / ${ROOT} rw - cgroup2 cgroup2 rw\n11 1 0:27 / ${ROOT}/cpu,cpuacct rw - cgroup cgroup rw,cpu,cpuacct\n12 1 0:28 / ${ROOT}/cpuset rw - cgroup cgroup rw,cpuset\n13 1 0:29 / ${ROOT} rw - tmpfs tmpfs rw\n`

// Namespace symlinks are exposed through the same fake map as text entries.
function linkTargetOf(files: Record<string, string>, linkPath: string): string {
  const target = files[linkPath]
  if (target === undefined) {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
  return target.trim()
}

function fakeFs(files: Record<string, string>) {
  return {
    readFile: async (filePath: string): Promise<string> => {
      const content = files[filePath]
      if (content === undefined) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return content
    },
    exists: async (filePath: string): Promise<boolean> => filePath in files
  }
}

function baseFiles(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    '/proc/1/cgroup': '0::/\n',
    '/proc/1/environ': 'PATH=/usr/bin\0container=docker\0',
    '/proc/self/cgroup': '0::/user.slice/user-1000.slice/user@1000.service/orca_ptys_x.scope\n',
    '/proc/self/mountinfo': MOUNTINFO,
    '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
    '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
    [`${ROOT}/cgroup.controllers`]: 'cpu memory pids\n',
    [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\nuser_usec 500000\n',
    [`${ROOT}/cpu.max`]: '200000 100000\n',
    [`${ROOT}/cpuset.cpus.effective`]: '0-3\n',
    ...overrides
  }
}

function deps(
  files: Record<string, string>,
  clock: bigint[],
  extra: Partial<ContainerCpuDeps> = {}
): ContainerCpuDeps {
  const fs = fakeFs(files)
  let tick = 0
  return {
    platform: 'linux',
    readFile: fs.readFile,
    readLink: async (linkPath: string) => linkTargetOf(files, linkPath),
    exists: fs.exists,
    nowNs: () => {
      const value = clock[Math.min(tick, clock.length - 1)]
      tick += 1
      return value
    },
    ...extra
  }
}

async function sampleWith(
  beforeFiles: Record<string, string>,
  afterFiles: Record<string, string>,
  options: { wallNs?: bigint; deniedSuffix?: string } = {}
) {
  const wallNs = options.wallNs ?? 1_000_000_000n
  let phase: 'before' | 'after' = 'before'
  const baseDeps: ContainerCpuDeps = {
    platform: 'linux',
    readFile: async (filePath: string) => {
      if (options.deniedSuffix !== undefined && filePath.endsWith(options.deniedSuffix)) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      const content = (phase === 'before' ? beforeFiles : afterFiles)[filePath]
      if (content === undefined) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return content
    },
    readLink: async (linkPath: string) => linkTargetOf(beforeFiles, linkPath),
    exists: async () => false,
    nowNs: () => (phase === 'before' ? 0n : wallNs)
  }
  const probe = await beginContainerCpuSample(baseDeps)
  phase = 'after'
  return probe ? finishContainerCpuSample(probe, baseDeps) : undefined
}

describe('pure parsers and math', () => {
  it('parses cgroup paths and cpuset lists', () => {
    expect(parseCgroupV2Path('0::/docker/abc\n')).toBe('/docker/abc')
    expect(parseCgroupV2Path('0::/\n')).toBe('/')
    expect(parseCgroupV2Path('12:cpu:/x\n')).toBeNull()
    expect(parseCgroupV1Paths('7:cpu,cpuacct:/docker/abc\n3:cpuset:/docker/abc\n').get('cpu')).toBe(
      '/docker/abc'
    )
    expect(parseCpusetCpuCount('0-1,4,6')).toBe(4)
    expect(parseCpusetCpuCount('2')).toBe(1)
    expect(parseCpusetCpuCount('')).toBeNull()
    expect(parseCpusetCpuCount('3-1')).toBeNull()
    expect(parseCpusetCpuCount('abc')).toBeNull()
  })

  it('parses cpu.max including fractional quotas', () => {
    expect(parseCpuMax('max 100000')).toEqual({ kind: 'unlimited' })
    expect(parseCpuMax('50000 100000')).toEqual({
      kind: 'quota',
      rational: { num: 50000n, den: 100000n }
    })
    expect(parseCpuMax('150000 100000')).toEqual({
      kind: 'quota',
      rational: { num: 150000n, den: 100000n }
    })
    expect(parseCpuMax('0 100000')).toBeNull()
    expect(parseCpuMax('-1 100000')).toBeNull()
    expect(parseCpuMax('100000 0')).toBeNull()
    expect(parseCpuMax('garbage')).toBeNull()
    // Only plain decimal integer tokens are cgroup cpu.max values; Number() coercion is not used.
    expect(parseCpuMax('0x10000 100000')).toBeNull()
    expect(parseCpuMax('1e5 100000')).toBeNull()
    expect(parseCpuMax('100000 1e5')).toBeNull()
    expect(parseCpuMax('+100000 100000')).toBeNull()
  })

  it('computes percentages from bigint deltas, including idle zero and saturation clamp', () => {
    expect(computeContainerCpuUsagePercent(0n, 1_000_000_000n, 2)).toBe(0)
    expect(computeContainerCpuUsagePercent(1_000_000_000n, 1_000_000_000n, 2)).toBe(50)
    expect(computeContainerCpuUsagePercent(1_000_000_000n, 1_000_000_000n, 0.5)).toBe(100)
    expect(computeContainerCpuUsagePercent(3_000_000_000n, 1_000_000_000n, 2)).toBe(100)
    expect(computeContainerCpuUsagePercent(-1n, 1_000_000_000n, 2)).toBeNull()
    expect(computeContainerCpuUsagePercent(1n, 0n, 2)).toBeNull()
    expect(computeContainerCpuUsagePercent(1_000_000_000n, 1_000_000_000n, 0)).toBeNull()
  })

  it('keeps small fractional quotas precise instead of truncating to zero', () => {
    // 1 µs over 111 ms on a 0.001-core quota is 0.9%, not 0%.
    expect(computeContainerCpuUsagePercent(1_000n, 111_000_000n, 0.001)).toBe(0.9)
    // Truly idle is exactly 0.
    expect(computeContainerCpuUsagePercent(0n, 111_000_000n, 0.001)).toBe(0)
    // Positive usage under the 0.1% display floor stays a small positive fraction, never 0.
    const tiny = computeContainerCpuUsagePercent(1n, 1_000_000_000n, 1)
    expect(tiny).not.toBeNull()
    expect(tiny).toBeGreaterThan(0)
    expect(tiny).toBeLessThan(0.1)
    // Real 0.075% (225_000ns over 100ms on 3 cores) stays strictly below the display floor.
    const realTiny = computeContainerCpuUsagePercent(225_000n, 100_000_000n, 3)
    expect(realTiny).toBeGreaterThan(0)
    expect(realTiny).toBeLessThan(0.1)
    // Exact 0.1% (300_000ns over 100ms on 3 cores) must round to 0.1, not 0.099: 0.3/3 is
    // 0.09999999999999999 in floats, so the boundary comparison uses BigInt.
    expect(computeContainerCpuUsagePercent(300_000n, 100_000_000n, 3)).toBe(0.1)
    // 0.000075% (75ns over 100ms on 1 core) stays a tiny positive value under the floor.
    const microTiny = computeContainerCpuUsagePercent(75n, 100_000_000n, 1)
    expect(microTiny).toBeGreaterThan(0)
    expect(microTiny).toBeLessThan(0.1)
    // 0.1% and above round to the normal one-decimal value.
    expect(computeContainerCpuUsagePercent(1_000_000n, 1_000_000_000n, 1)).toBe(0.1)
  })

  it('treats exact rational quotas consistently at the 0.1% boundary', () => {
    // A 30000/100000 = 0.3-core quota over 100ms: 90_000ns is exactly 0.3% -> 0.3.
    expect(
      computeContainerCpuUsagePercent(90_000n, 100_000_000n, { num: 30_000n, den: 100_000n })
    ).toBe(0.3)
    // 30_000ns on the same quota is exactly 0.1%.
    expect(
      computeContainerCpuUsagePercent(30_000n, 100_000_000n, { num: 30_000n, den: 100_000n })
    ).toBe(0.1)
    // 29_999ns is just under 0.1%: must stay strictly below the floor.
    const under = computeContainerCpuUsagePercent(29_999n, 100_000_000n, {
      num: 30_000n,
      den: 100_000n
    })
    expect(under).toBeGreaterThan(0)
    expect(under).toBeLessThan(0.1)
  })

  it('keeps bigint precision past Number.MAX_SAFE_INTEGER', () => {
    const before = (BigInt(Number.MAX_SAFE_INTEGER) + 1_000_000n) * 1000n
    const after = before + 500_000_000n
    const stat = (nanos: bigint) => `usage_usec ${nanos / 1000n}\n`
    const beforeNanos = parseCpuStatUsageNanos(stat(before))
    const afterNanos = parseCpuStatUsageNanos(stat(after))
    expect(beforeNanos).toBe(before)
    expect(afterNanos! - beforeNanos!).toBe(500_000_000n)
    expect(computeContainerCpuUsagePercent(afterNanos! - beforeNanos!, 1_000_000_000n, 2)).toBe(25)
  })
})

describe('path and boundary helpers', () => {
  it('rejects .. escapes before normalization and keeps root distinct', () => {
    expect(guestRelativePath('/../outside')).toBeNull()
    expect(guestRelativePath('/docker/../outside')).toBeNull()
    expect(guestRelativePath('/docker/abc')).toBe('/docker/abc')
    expect(guestRelativePath('/')).toBeNull()
  })

  it('maps cgroup paths relative to a mount root without duplicating it', () => {
    const entries = parseCgroupMounts(
      `20 1 0:30 /guest ${ROOT}/cpu,cpuacct rw - cgroup cgroup rw,cpu,cpuacct\n`
    )
    const mount = entries[0]
    expect(mount.root).toBe('/guest')
    expect(mountRelativePath(mount, '/guest')).toBe(`${ROOT}/cpu,cpuacct`)
    expect(mountRelativePath(mount, '/guest/child')).toBe(`${ROOT}/cpu,cpuacct/child`)
  })

  it('identifies runtime container boundaries, never a host service scope', () => {
    expect(containerRuntimeBoundary('/docker/abc123')).toBe('/docker/abc123')
    expect(containerRuntimeBoundary('/lxc/demo')).toBe('/lxc/demo')
    expect(containerRuntimeBoundary('/system.slice/docker-abcdef.scope')).toBe(
      '/system.slice/docker-abcdef.scope'
    )
    expect(containerRuntimeBoundary('/system.slice/pod-abc/init.scope')).toBeNull()
    expect(containerRuntimeBoundary('/init.scope')).toBeNull()
    expect(containerRuntimeBoundary('/system.slice/sshd.service')).toBeNull()
  })

  it('rejects Kubernetes QoS and pod ancestors but accepts a real container leaf', () => {
    // QoS / pod groups aggregate many containers; measuring them double-counts.
    expect(containerRuntimeBoundary('/kubepods/burstable')).toBeNull()
    expect(containerRuntimeBoundary('/kubepods/besteffort')).toBeNull()
    expect(containerRuntimeBoundary('/kubepods.slice/kubepods-burstable.slice')).toBeNull()
    expect(
      containerRuntimeBoundary(
        '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice'
      )
    ).toBeNull()
    expect(
      containerRuntimeBoundary(
        '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice/cri-containerd-abc123.scope'
      )
    ).toBe(
      '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice/cri-containerd-abc123.scope'
    )
    expect(containerRuntimeBoundary('/kubepods/burstable/pod123/docker-abc.scope')).toBe(
      '/kubepods/burstable/pod123/docker-abc.scope'
    )
    expect(containerRuntimeBoundary('/kubepods/besteffort/crio-abc.scope')).toBe(
      '/kubepods/besteffort/crio-abc.scope'
    )
  })
})

describe('cgroup v2 container sampling', () => {
  it('measures 1 core busy of 2 allocated as 50 percent', async () => {
    const before = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n' })
    const after = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 2000000\n' })
    expect(await sampleWith(before, after)).toEqual({
      containerCpuUsagePercent: 50,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v2-quota'
    })
  })

  it('reports 0 only for a truly idle, fully proven container window', async () => {
    const files = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 123456\n' })
    expect((await sampleWith(files, files))?.containerCpuUsagePercent).toBe(0)
  })

  it('supports fractional quotas 0.5 and 1.5 cores', async () => {
    const half = baseFiles({ [`${ROOT}/cpu.max`]: '50000 100000\n' })
    const halfBefore = { ...half, [`${ROOT}/cpu.stat`]: 'usage_usec 1000\n' }
    const halfAfter = { ...half, [`${ROOT}/cpu.stat`]: 'usage_usec 501000\n' }
    expect((await sampleWith(halfBefore, halfAfter))?.containerCpuUsagePercent).toBe(100)
    const oneAndHalf = baseFiles({ [`${ROOT}/cpu.max`]: '150000 100000\n' })
    const before = { ...oneAndHalf, [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' }
    const after = { ...oneAndHalf, [`${ROOT}/cpu.stat`]: 'usage_usec 750000\n' }
    const sample = await sampleWith(before, after)
    expect(sample?.containerCpuUsagePercent).toBe(50)
    expect(sample?.containerCpuLimitCores).toBe(1.5)
  })

  it('uses the tighter parent quota than the guest root quota', async () => {
    const filesBefore: Record<string, string> = baseFiles({
      '/proc/1/cgroup': '0::/lxc/demo\n',
      [`${ROOT}/lxc/demo/cpu.max`]: 'max 100000\n',
      [`${ROOT}/lxc/demo/cpu.stat`]: 'usage_usec 0\n',
      [`${ROOT}/lxc/demo/cpuset.cpus.effective`]: '0-3\n',
      [`${ROOT}/lxc/cpu.max`]: '50000 100000\n'
    })
    const filesAfter: Record<string, string> = {
      ...filesBefore,
      [`${ROOT}/lxc/demo/cpu.stat`]: 'usage_usec 250000\n'
    }
    expect(await sampleWith(filesBefore, filesAfter)).toEqual({
      containerCpuUsagePercent: 50,
      containerCpuLimitCores: 0.5,
      containerCpuLimitBasis: 'cgroup-v2-quota'
    })
  })

  it('labels the binding constraint when a quota is looser than the cpuset', async () => {
    const files = baseFiles({
      [`${ROOT}/cpu.max`]: '400000 100000\n',
      [`${ROOT}/cpuset.cpus.effective`]: '0-1\n'
    })
    const before = { ...files, [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' }
    const after = { ...files, [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n' }
    // 1 core of a 2-core cpuset, quota allows 4: the cpuset binds → cgroup-v2-cpuset, not quota.
    expect(await sampleWith(before, after)).toEqual({
      containerCpuUsagePercent: 50,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v2-cpuset'
    })
  })

  it('measures the guest root even when this process runs in an internal service slice', async () => {
    const before = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' })
    const after = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n' })
    expect((await sampleWith(before, after))?.containerCpuUsagePercent).toBe(50)
  })

  it('fails closed to null (never 0) when cpu.stat, cpu.max, or cpuset is missing or malformed', async () => {
    const before = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' })
    const missingStat = baseFiles()
    delete missingStat[`${ROOT}/cpu.stat`]
    expect((await sampleWith(missingStat, before))?.containerCpuUsagePercent).toBeNull()

    const badMax = baseFiles({
      [`${ROOT}/cpu.max`]: '0 100000\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n'
    })
    const badMaxAfter = { ...badMax, [`${ROOT}/cpu.stat`]: 'usage_usec 100000\n' }
    const badMaxSample = await sampleWith(badMax, badMaxAfter)
    expect(badMaxSample?.containerCpuUsagePercent).toBeNull()
    expect(badMaxSample?.containerCpuLimitBasis).toBe('unavailable')

    const badCpuset = baseFiles({
      [`${ROOT}/cpuset.cpus.effective`]: '',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n'
    })
    expect((await sampleWith(badCpuset, badCpuset))?.containerCpuUsagePercent).toBeNull()

    const badStat = baseFiles({ [`${ROOT}/cpu.stat`]: 'nonsense\n' })
    expect((await sampleWith(badStat, badStat))?.containerCpuUsagePercent).toBeNull()
  })

  it('treats EACCES on cpu.max as unreadable, not as an absent quota', async () => {
    const before = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' })
    const after = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n' })
    // Control: the same 1s window with a readable quota is measurable.
    expect((await sampleWith(before, after))?.containerCpuUsagePercent).toBe(50)
    // Reading EACCES as "absent" would drop the quota and report 25% of the 4-CPU cpuset.
    expect(await sampleWith(before, after, { deniedSuffix: '/cpu.max' })).toEqual({
      containerCpuUsagePercent: null,
      containerCpuLimitCores: null,
      containerCpuLimitBasis: 'unavailable'
    })
  })

  it('fails closed instead of inflating usage when the final counter read is slow', async () => {
    // Constant 25% of 2 cores over a 100ms window. A late end read returns a counter that
    // covers more wall time than the timestamp taken before it (100ms late would read 50%).
    const files = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' })
    const run = async (readDelayNs: bigint, usageUsecAfter: number) => {
      let nowNs = 0n
      let finishing = false
      const slow = deps(files, [], {
        readFile: async (filePath: string) => {
          if (finishing && filePath === `${ROOT}/cpu.stat`) {
            nowNs += readDelayNs
            return `usage_usec ${usageUsecAfter}\n`
          }
          return fakeFs(files).readFile(filePath)
        },
        nowNs: () => nowNs
      })
      const probe = await beginContainerCpuSample(slow)
      finishing = true
      nowNs = 100_000_000n
      return (await finishContainerCpuSample(probe!, slow)).containerCpuUsagePercent
    }
    expect(await run(100_000_000n, 100_000)).toBeNull()
    // A 4ms read is placed at its midpoint: 51ms of CPU over 102ms on 2 cores is still 25%.
    expect(await run(4_000_000n, 51_000)).toBe(25)
  })

  it('fails closed on counter reset and non-positive wall delta', async () => {
    const before = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 2000000\n' })
    const after = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n' })
    expect((await sampleWith(before, after))?.containerCpuUsagePercent).toBeNull()

    const same = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 1000\n' })
    expect((await sampleWith(same, same, { wallNs: 0n }))?.containerCpuUsagePercent).toBeNull()
  })

  it('fails closed when cpu.max, cpuset, guest root or mount identity changes mid-sample', async () => {
    const before = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' })
    const changedQuota = baseFiles({
      [`${ROOT}/cpu.max`]: '400000 100000\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n'
    })
    expect((await sampleWith(before, changedQuota))?.containerCpuUsagePercent).toBeNull()

    const changedCpuset = baseFiles({
      [`${ROOT}/cpuset.cpus.effective`]: '0-7\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n'
    })
    expect((await sampleWith(before, changedCpuset))?.containerCpuUsagePercent).toBeNull()

    const changedRoot = baseFiles({
      '/proc/1/cgroup': '0::/docker/other\n',
      [`${ROOT}/docker/other/cpu.stat`]: 'usage_usec 1000000\n',
      [`${ROOT}/docker/other/cpu.max`]: '200000 100000\n',
      [`${ROOT}/docker/other/cpuset.cpus.effective`]: '0-3\n'
    })
    expect((await sampleWith(before, changedRoot))?.containerCpuUsagePercent).toBeNull()

    // Same PID 1 path and limits, but the cgroup mount itself was replaced (new device).
    const remounted = baseFiles({
      '/proc/self/mountinfo': MOUNTINFO.replace('0:26', '0:99'),
      [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n'
    })
    expect((await sampleWith(before, remounted))?.containerCpuUsagePercent).toBeNull()
  })

  it('uses the visible cpuset as denominator with cgroup-v2-cpuset when no quota is set', async () => {
    const files = baseFiles({
      [`${ROOT}/cpu.max`]: 'max 100000\n',
      [`${ROOT}/cpuset.cpus.effective`]: '0-1\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n'
    })
    const after = { ...files, [`${ROOT}/cpu.stat`]: 'usage_usec 1000000\n' }
    expect(await sampleWith(files, after)).toEqual({
      containerCpuUsagePercent: 50,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v2-cpuset'
    })
  })

  it('keeps the ratio unchanged when probe work delays the window', async () => {
    // A 60ms detection delay inside finish must move the end timestamp with the usage read:
    // 0.53s busy of 1 core over the true 1.06s window on 2 cores is 25%, not 26.5%.
    const beforeFiles = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 0\n' })
    const afterFiles = baseFiles({ [`${ROOT}/cpu.stat`]: 'usage_usec 530000\n' })
    let phase: 'before' | 'after' = 'before'
    let nowNs = 0n
    const baseDeps: ContainerCpuDeps = {
      platform: 'linux',
      readFile: async (filePath: string) => {
        if (phase === 'after' && filePath === '/proc/self/mountinfo') {
          nowNs += 60_000_000n
        }
        const content = (phase === 'before' ? beforeFiles : afterFiles)[filePath]
        if (content === undefined) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
        return content
      },
      readLink: async (linkPath: string) => linkTargetOf(beforeFiles, linkPath),
      exists: async () => false,
      nowNs: () => nowNs
    }
    const probe = await beginContainerCpuSample(baseDeps)
    expect(probe).toBeDefined()
    phase = 'after'
    nowNs = 1_000_000_000n
    const sample = await finishContainerCpuSample(probe!, baseDeps)
    expect(sample.containerCpuUsagePercent).toBe(25)
  })
})

describe('membership detection', () => {
  it('omits container fields outside Linux and on a bare systemd Linux host', async () => {
    const files = baseFiles()
    const bareHost = {
      '/proc/1/cgroup': '0::/init.scope\n',
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/self/mountinfo': MOUNTINFO,
      '/proc/1/ns/cgroup': 'cgroup:[4026531835]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026531835]\n',
      [`${ROOT}/cgroup.controllers`]: 'cpu memory\n'
    }
    expect(await beginContainerCpuSample(deps(bareHost, [0n, 1n]))).toBeUndefined()
    expect(
      await beginContainerCpuSample(deps(files, [0n, 1n], { platform: 'darwin' }))
    ).toBeUndefined()
    expect(
      await beginContainerCpuSample(deps(files, [0n, 1n], { platform: 'win32' }))
    ).toBeUndefined()
  })

  it('omits container fields for an unmarked /system.slice bind mount', async () => {
    // Non-root mountinfo root that is a plain host slice, no markers, no private namespace.
    const files = baseFiles({
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/cgroup': '0::/system.slice\n',
      '/proc/self/mountinfo': `10 1 0:26 /system.slice ${ROOT} rw - cgroup2 cgroup2 rw\n`,
      '/proc/1/ns/cgroup': 'cgroup:[4026531835]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026531835]\n'
    })
    expect(await beginContainerCpuSample(deps(files, [0n, 1n]))).toBeUndefined()
  })

  it('fails closed when PID 1 and mount root are a Kubernetes QoS aggregate', async () => {
    const files = baseFiles({
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/cgroup': '0::/kubepods/burstable\n',
      '/proc/self/mountinfo': `10 1 0:26 /kubepods/burstable ${ROOT} rw - cgroup2 cgroup2 rw\n`,
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n'
    })
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    expect(probe).toBeDefined()
    expect(probe!.scope.kind).toBe('unknown')
    const sample = await finishContainerCpuSample(probe!, deps(files, [0n, 1_000_000_000n]))
    expect(sample).toEqual({
      containerCpuUsagePercent: null,
      containerCpuLimitCores: null,
      containerCpuLimitBasis: 'unavailable'
    })
  })

  it('fails closed for an unmarked kubepods aggregate even with host or unreadable ns links', async () => {
    // Unmarked host namespace: PID 1 path and mount root both name the QoS aggregate.
    const hostNs = baseFiles({
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/cgroup': '0::/kubepods/burstable\n',
      '/proc/self/mountinfo': `10 1 0:26 /kubepods/burstable ${ROOT} rw - cgroup2 cgroup2 rw\n`,
      '/proc/1/ns/cgroup': 'cgroup:[4026531835]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026531835]\n'
    })
    const hostProbe = await beginContainerCpuSample(deps(hostNs, [0n, 1_000_000_000n]))
    expect(hostProbe).toBeDefined()
    expect(hostProbe!.scope.kind).toBe('unknown')
    expect(
      (await finishContainerCpuSample(hostProbe!, deps(hostNs, [0n, 1_000_000_000n])))
        .containerCpuUsagePercent
    ).toBeNull()

    // Unreadable namespace links: still fail closed, never omitted and never 50%.
    const noNs = baseFiles({
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/cgroup': '0::/kubepods/burstable\n',
      '/proc/self/mountinfo': `10 1 0:26 /kubepods/burstable ${ROOT} rw - cgroup2 cgroup2 rw\n`
    })
    delete noNs['/proc/1/ns/cgroup']
    delete noNs['/proc/self/ns/cgroup']
    const noNsProbe = await beginContainerCpuSample(deps(noNs, [0n, 1_000_000_000n]))
    expect(noNsProbe).toBeDefined()
    expect(noNsProbe!.scope.kind).toBe('unknown')
  })

  it('fails closed for a private-namespace kubepods aggregate mount root with PID 1 at root', async () => {
    const files = baseFiles({
      '/proc/1/cgroup': '0::/\n',
      '/proc/self/mountinfo': `10 1 0:26 /kubepods/burstable ${ROOT} rw - cgroup2 cgroup2 rw\n`
    })
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    expect(probe).toBeDefined()
    expect(probe!.scope.kind).toBe('unknown')
    expect(
      (await finishContainerCpuSample(probe!, deps(files, [0n, 1_000_000_000n])))
        .containerCpuUsagePercent
    ).toBeNull()
  })

  it('omits container fields for a private-namespace unmarked /system.slice mount root', async () => {
    // Private cgroupns but no container markers and a plain host slice mount: not a container.
    const files = baseFiles({
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/cgroup': '0::/\n',
      '/proc/self/mountinfo': `10 1 0:26 /system.slice ${ROOT} rw - cgroup2 cgroup2 rw\n`
    })
    expect(await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))).toBeUndefined()
  })

  it('fails closed for a v1 aggregate mount root under a private cgroup namespace', async () => {
    const files = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/kubepods/burstable\n3:cpuset:/kubepods/burstable\n',
      '/proc/1/environ': 'container=docker\0',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/mountinfo': [
        `11 1 0:2 /kubepods/burstable ${ROOT}/cpu,cpuacct ro - cgroup cgroup rw,cpu,cpuacct`,
        `12 1 0:3 /kubepods/burstable ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`
      ].join('\n'),
      [`${ROOT}/cpu,cpuacct/kubepods/burstable/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/kubepods/burstable/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/kubepods/burstable/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/kubepods/burstable/cpuset.effective_cpus`]: '0-3\n'
    }
    const after = {
      ...files,
      [`${ROOT}/cpu,cpuacct/kubepods/burstable/cpuacct.usage`]: '1500000000\n'
    }
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    expect(probe).toBeDefined()
    expect(probe!.scope.kind).toBe('unknown')
    const sample = await finishContainerCpuSample(probe!, deps(after, [0n, 1_000_000_000n]))
    expect(sample.containerCpuUsagePercent).toBeNull()
  })

  it('rejects the init host cgroup namespace inode 4026531835 even with markers', async () => {
    // Markers + `/` mount, but both namespace links point at the init (host) namespace.
    const files = baseFiles({
      '/proc/1/ns/cgroup': 'cgroup:[4026531835]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026531835]\n'
    })
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    expect(probe).toBeDefined()
    expect(probe!.scope.kind).toBe('unknown')
    const sample = await finishContainerCpuSample(probe!, deps(files, [0n, 1_000_000_000n]))
    expect(sample.containerCpuUsagePercent).toBeNull()
    expect(sample.containerCpuLimitBasis).toBe('unavailable')
  })

  it('measures a pure cgroup v1 guest under a private cgroup namespace', async () => {
    const files = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/\n3:cpuset:/\n',
      '/proc/1/environ': 'container=docker\0',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/mountinfo': [
        `11 1 0:2 / ${ROOT}/cpu,cpuacct ro - cgroup cgroup rw,cpu,cpuacct`,
        `12 1 0:3 / ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`
      ].join('\n'),
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/cpuset.effective_cpus`]: '0-3\n'
    }
    const after = { ...files, [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1500000000\n' }
    const sample = await sampleWith(files, after)
    expect(sample).toEqual({
      containerCpuUsagePercent: 25,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })
  })

  it('measures the guest root in a marked private systemd guest even when PID 1 is /init.scope', async () => {
    const files = baseFiles({
      '/proc/1/cgroup': '0::/init.scope\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n',
      // Sibling workload usage lives in the guest root counter, not in init.scope.
      [`${ROOT}/init.scope/cpu.stat`]: 'usage_usec 0\n'
    })
    const after = {
      ...files,
      [`${ROOT}/cpu.stat`]: 'usage_usec 1500000\n',
      [`${ROOT}/init.scope/cpu.stat`]: 'usage_usec 10\n'
    }
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    expect(probe).toBeDefined()
    const sample = await sampleWith(files, after)
    expect(sample?.containerCpuUsagePercent).toBe(75)
    expect(sample?.containerCpuLimitCores).toBe(2)
  })

  it('recognizes a container via markers when /proc/1/environ is unreadable', async () => {
    const files = baseFiles()
    delete files['/proc/1/environ']
    const probe = await beginContainerCpuSample(
      deps(files, [0n, 1_000_000_000n], {
        readFile: async (filePath: string) => {
          if (filePath === '/proc/1/environ') {
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
          }
          const content: string | undefined = files[filePath]
          if (content === undefined) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return content
        },
        exists: async (filePath: string) => filePath === '/.dockerenv'
      })
    )
    expect(probe).toBeDefined()
  })

  it('fails closed to null when a proven container has no readable cgroup mount', async () => {
    const files = baseFiles({
      // Container markers prove membership, but the cgroup2 mount vanished (tmpfs over it).
      '/proc/self/mountinfo': `13 1 0:29 / ${ROOT} rw - tmpfs tmpfs rw\n`
    })
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    expect(probe).toBeDefined()
    const sample = await finishContainerCpuSample(probe!, deps(files, [0n, 1_000_000_000n]))
    expect(sample).toEqual({
      containerCpuUsagePercent: null,
      containerCpuLimitCores: null,
      containerCpuLimitBasis: 'unavailable'
    })
  })

  it('rejects /../outside as a guest root instead of clamping it', async () => {
    const files = baseFiles({
      '/proc/1/cgroup': '0::/../outside\n',
      [`${ROOT}/outside/cpu.stat`]: 'usage_usec 0\n',
      [`${ROOT}/outside/cpu.max`]: '200000 100000\n',
      [`${ROOT}/outside/cpuset.cpus.effective`]: '0-3\n'
    })
    const probe = await beginContainerCpuSample(deps(files, [0n, 1_000_000_000n]))
    // Rejected: either not a container (omitted) or a probe with no reading (null), never a number.
    expect(probe === undefined || probe.before === null).toBe(true)
  })
})

describe('abort checkpoints', () => {
  it('stops a probe read chain as soon as the signal aborts', async () => {
    const files = baseFiles()
    const controller = new AbortController()
    let reads = 0
    const abortedDeps: ContainerCpuDeps = {
      platform: 'linux',
      signal: controller.signal,
      readFile: async (filePath: string) => {
        reads += 1
        // Abort after the very first read; every later file must be skipped.
        controller.abort()
        const content = files[filePath]
        if (content === undefined) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
        return content
      },
      readLink: async (linkPath: string) => linkTargetOf(files, linkPath),
      exists: async () => false,
      nowNs: () => 0n
    }
    const probe = await beginContainerCpuSample(abortedDeps)
    expect(probe).toBeUndefined()
    expect(reads).toBe(1)
  })

  it('stops finish reads when the signal aborts mid-sample', async () => {
    const files = baseFiles()
    const controller = new AbortController()
    const base: ContainerCpuDeps = {
      platform: 'linux',
      readFile: async (filePath: string) => {
        const content = files[filePath]
        if (content === undefined) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
        return content
      },
      readLink: async (linkPath: string) => linkTargetOf(files, linkPath),
      exists: async () => false,
      nowNs: () => 0n
    }
    const probe = await beginContainerCpuSample(base)
    expect(probe).toBeDefined()
    let finishReads = 0
    controller.abort()
    const stopped = await finishContainerCpuSample(probe!, {
      ...base,
      signal: controller.signal,
      readFile: async (filePath: string) => {
        finishReads += 1
        return base.readFile!(filePath)
      }
    })
    expect(finishReads).toBe(0)
    expect(stopped.containerCpuUsagePercent).toBeNull()
  })
})

describe('finishContainerCpuSample guards', () => {
  it('returns unavailable when the probe had no reading', async () => {
    const probe: ContainerCpuProbe = {
      scope: { kind: 'unknown' },
      before: null,
      startedAtNs: 0n
    }
    expect(await finishContainerCpuSample(probe)).toEqual({
      containerCpuUsagePercent: null,
      containerCpuLimitCores: null,
      containerCpuLimitBasis: 'unavailable'
    })
  })
})
