import { describe, expect, it } from 'vitest'
import {
  beginContainerCpuSample,
  finishContainerCpuSample,
  type ContainerCpuDeps
} from './container-cpu-usage'

const ROOT = '/sys/fs/cgroup'

function linkTargetOf(files: Record<string, string>, linkPath: string): string {
  const target = files[linkPath]
  if (target === undefined) {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
  return target.trim()
}

async function sampleWith(
  beforeFiles: Record<string, string>,
  afterFiles: Record<string, string>,
  isDenied: (filePath: string) => boolean = () => false
) {
  let phase: 'before' | 'after' = 'before'
  const baseDeps: ContainerCpuDeps = {
    platform: 'linux',
    readFile: async (filePath: string) => {
      if (isDenied(filePath)) {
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
    nowNs: () => (phase === 'before' ? 0n : 1_000_000_000n)
  }
  const probe = await beginContainerCpuSample(baseDeps)
  phase = 'after'
  return probe ? finishContainerCpuSample(probe, baseDeps) : undefined
}

describe('cgroup v1 container sampling', () => {
  const v1Mountinfo = [
    `10 1 0:1 / ${ROOT} ro - tmpfs tmpfs rw`,
    `11 1 0:2 / ${ROOT}/cpu,cpuacct ro - cgroup cgroup rw,cpu,cpuacct`,
    `12 1 0:3 / ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`
  ].join('\n')

  function v1Files(overrides: Record<string, string> = {}): Record<string, string> {
    return {
      '/proc/1/cgroup': '7:cpu,cpuacct:/docker/abc\n3:cpuset:/docker/abc\n',
      '/proc/1/environ': 'container=docker\0',
      '/proc/self/mountinfo': v1Mountinfo,
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '1000000000\n',
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.cfs_quota_us': '200000\n',
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.cfs_period_us': '100000\n',
      '/sys/fs/cgroup/cpuset/docker/abc/cpuset.effective_cpus': '0-3\n',
      ...overrides
    }
  }

  it('measures quota, unlimited, reset and missing files', async () => {
    const before = v1Files()
    const after = v1Files({
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '2500000000\n'
    })
    expect(await sampleWith(before, after)).toEqual({
      containerCpuUsagePercent: 75,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })

    const unlimited = v1Files({
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.cfs_quota_us': '-1\n'
    })
    const unlimitedAfter = {
      ...unlimited,
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '2000000000\n'
    }
    const unlimitedSample = await sampleWith(unlimited, unlimitedAfter)
    expect(unlimitedSample?.containerCpuLimitBasis).toBe('cgroup-v1-cpuset')
    expect(unlimitedSample?.containerCpuLimitCores).toBe(4)
    expect(unlimitedSample?.containerCpuUsagePercent).toBe(25)

    const resetAfter = v1Files({
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '500\n'
    })
    expect((await sampleWith(before, resetAfter))?.containerCpuUsagePercent).toBeNull()

    const missing: Record<string, string> = v1Files()
    delete missing['/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage']
    expect((await sampleWith(missing, missing))?.containerCpuUsagePercent).toBeNull()
  })

  it('prefers a v1 cpuacct hierarchy over a hybrid cgroup2 mount without the cpu controller', async () => {
    const hybrid = v1Files({
      '/proc/self/mountinfo': `${v1Mountinfo}\n14 1 0:4 / ${ROOT} ro - cgroup2 cgroup2 rw\n`,
      [`${ROOT}/cgroup.controllers`]: 'memory pids\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n'
    })
    const after = {
      ...hybrid,
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '2500000000\n'
    }
    const sample = await sampleWith(hybrid, after)
    expect(sample?.containerCpuUsagePercent).toBe(75)
    expect(sample?.containerCpuLimitBasis).toBe('cgroup-v1-quota')
  })

  it('fails closed for a marked private v1 guest whose aggregate mount root sits under PID 1 /', async () => {
    // PID 1 is at `/` with a marked private namespace, but the v1 mounts are rooted at the
    // kubepods/burstable aggregate. That aggregate must never be measured as 50%.
    const aggregateFiles = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/\n3:cpuset:/\n',
      '/proc/1/environ': 'container=docker\0',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/mountinfo': [
        `11 1 0:2 /kubepods/burstable ${ROOT}/cpu,cpuacct ro - cgroup cgroup rw,cpu,cpuacct`,
        `12 1 0:3 /kubepods/burstable ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`
      ].join('\n'),
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/cpuset.effective_cpus`]: '0-3\n'
    }
    const after = {
      ...aggregateFiles,
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1500000000\n'
    }
    const sample = await sampleWith(aggregateFiles, after)
    expect(sample?.containerCpuUsagePercent ?? null).toBeNull()
    expect(sample?.containerCpuLimitBasis ?? 'unavailable').toBe('unavailable')
  })

  it('fails closed for a marked private hybrid fallback with an aggregate v1 mount root', async () => {
    // cgroup2 mount without the cpu controller forces the v1 fallback; its aggregate mount
    // root must still fail closed rather than report 50%.
    const hybridAggregate = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/\n3:cpuset:/\n',
      '/proc/1/environ': 'container=docker\0',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/mountinfo': [
        `11 1 0:2 /kubepods/burstable ${ROOT}/cpu,cpuacct ro - cgroup cgroup rw,cpu,cpuacct`,
        `12 1 0:3 /kubepods/burstable ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`,
        `14 1 0:4 / ${ROOT} ro - cgroup2 cgroup2 rw`
      ].join('\n'),
      [`${ROOT}/cgroup.controllers`]: 'memory pids\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n',
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/cpuset.effective_cpus`]: '0-3\n'
    }
    const after = {
      ...hybridAggregate,
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1500000000\n'
    }
    const sample = await sampleWith(hybridAggregate, after)
    expect(sample?.containerCpuUsagePercent ?? null).toBeNull()
    expect(sample?.containerCpuLimitBasis ?? 'unavailable').toBe('unavailable')
  })

  it('maps a v1 mount rooted below /guest without joining the root twice', async () => {
    const rooted = v1Files({
      '/proc/self/mountinfo': [
        `11 1 0:2 /guest ${ROOT}/cpu,cpuacct ro - cgroup cgroup rw,cpu,cpuacct`,
        `12 1 0:3 /guest ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`
      ].join('\n'),
      '/proc/1/cgroup': '7:cpu,cpuacct:/guest\n3:cpuset:/guest\n',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/sys/fs/cgroup/cpu,cpuacct/cpuacct.usage': '1000000000\n',
      '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us': '200000\n',
      '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us': '100000\n',
      '/sys/fs/cgroup/cpuset/cpuset.effective_cpus': '0-3\n'
    })
    const after = {
      ...rooted,
      '/sys/fs/cgroup/cpu,cpuacct/cpuacct.usage': '1500000000\n'
    }
    const sample = await sampleWith(rooted, after)
    expect(sample).toEqual({
      containerCpuUsagePercent: 25,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })
  })

  it('resolves cpu, cpuacct and cpuset from independent mounts and paths', async () => {
    const splitMountinfo = [
      `11 1 0:2 / ${ROOT}/cpuacct ro - cgroup cgroup rw,cpuacct`,
      `12 1 0:3 / ${ROOT}/cpu ro - cgroup cgroup rw,cpu`,
      `13 1 0:4 / ${ROOT}/cpuset ro - cgroup cgroup rw,cpuset`
    ].join('\n')
    const files = {
      '/proc/1/cgroup': '7:cpuacct:/docker/abc\n6:cpu:/docker/cpu-abc\n3:cpuset:/docker/set-abc\n',
      '/proc/1/environ': 'container=docker\0',
      '/proc/self/mountinfo': splitMountinfo,
      [`${ROOT}/cpuacct/docker/abc/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu/docker/cpu-abc/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu/docker/cpu-abc/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/docker/set-abc/cpuset.effective_cpus`]: '0-3\n'
    }
    const after = { ...files, [`${ROOT}/cpuacct/docker/abc/cpuacct.usage`]: '1500000000\n' }
    const sample = await sampleWith(files, after)
    expect(sample).toEqual({
      containerCpuUsagePercent: 25,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })
  })

  it('fails closed when the v1 cpuacct mount changes mid-sample', async () => {
    const before = v1Files()
    const swapped = v1Files({
      '/proc/self/mountinfo': v1Mountinfo.replace('11 1 0:2', '11 1 0:22'),
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '1500000000\n'
    })
    expect((await sampleWith(before, swapped))?.containerCpuUsagePercent).toBeNull()
  })

  it('treats unreadable v1 quota files as unavailable rather than unlimited', async () => {
    const before = v1Files()
    const after = v1Files({
      '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '2500000000\n'
    })
    // Control: the same 1s window with a readable quota is measurable.
    expect((await sampleWith(before, after))?.containerCpuUsagePercent).toBe(75)
    // Reading EACCES as "absent" would drop the quota and report 37.5% of the 4-CPU cpuset.
    const sample = await sampleWith(before, after, (filePath) =>
      /\/cpu\.cfs_(?:quota|period)_us$/.test(filePath)
    )
    expect(sample).toEqual({
      containerCpuUsagePercent: null,
      containerCpuLimitCores: null,
      containerCpuLimitBasis: 'unavailable'
    })
  })

  it('measures the guest root, not init.scope, when a marked private guest has PID 1 in /init.scope', async () => {
    const files = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/init.scope\n3:cpuset:/init.scope\n',
      '/proc/1/environ': 'container=lxc\0',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/mountinfo': v1Mountinfo,
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/cpuset.effective_cpus`]: '0-3\n',
      // Sibling workload usage lives in the guest root counter, not in init.scope.
      [`${ROOT}/cpu,cpuacct/init.scope/cpuacct.usage`]: '5\n',
      [`${ROOT}/cpu,cpuacct/init.scope/cpu.cfs_quota_us`]: '-1\n',
      [`${ROOT}/cpu,cpuacct/init.scope/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/init.scope/cpuset.effective_cpus`]: '0-3\n'
    }
    const after = {
      ...files,
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1500000000\n',
      [`${ROOT}/cpu,cpuacct/init.scope/cpuacct.usage`]: '15\n'
    }
    expect(await sampleWith(files, after)).toEqual({
      containerCpuUsagePercent: 25,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })
  })

  it.each([
    '/kubepods/pod1234/0123456789abcdef',
    '/kubepods/burstable/pod1234/0123456789abcdef',
    '/kubepods.slice/kubepods-pod1234_5678.slice/0123456789abcdef',
    '/kubepods.slice/kubepods-guaranteed.slice',
    '/kubepods/burstable'
  ])(
    'fails closed for marked private v1 mounts at / when PID 1 sits in unverified kubepods path %s',
    async (pid1Path) => {
      const files = {
        '/proc/1/cgroup': `7:cpu,cpuacct:${pid1Path}\n3:cpuset:${pid1Path}\n`,
        '/proc/1/environ': 'container=oci\0',
        '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
        '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
        '/proc/self/mountinfo': v1Mountinfo,
        [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1000000000\n',
        [`${ROOT}/cpu,cpuacct/cpu.cfs_quota_us`]: '200000\n',
        [`${ROOT}/cpu,cpuacct/cpu.cfs_period_us`]: '100000\n',
        [`${ROOT}/cpuset/cpuset.effective_cpus`]: '0-3\n'
      }
      const after = {
        ...files,
        [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1500000000\n'
      }
      expect(await sampleWith(files, after)).toEqual({
        containerCpuUsagePercent: null,
        containerCpuLimitCores: null,
        containerCpuLimitBasis: 'unavailable'
      })
    }
  )

  it.each([
    '/kubepods/pod1234/docker-abc.scope',
    '/kubepods/burstable/pod1234/docker-abc.scope',
    '/kubepods.slice/kubepods-pod1234_5678.slice/cri-containerd-abcdef.scope',
    '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice/cri-containerd-abcdef.scope'
  ])(
    'measures recognized v1 Kubernetes container leaf %s for active and idle zero',
    async (leaf) => {
      const files = {
        '/proc/1/cgroup': `7:cpu,cpuacct:${leaf}\n3:cpuset:${leaf}\n`,
        '/proc/1/environ': 'container=oci\0',
        '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
        '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
        '/proc/self/mountinfo': v1Mountinfo,
        [`${ROOT}/cpu,cpuacct${leaf}/cpuacct.usage`]: '1000000000\n',
        [`${ROOT}/cpu,cpuacct${leaf}/cpu.cfs_quota_us`]: '200000\n',
        [`${ROOT}/cpu,cpuacct${leaf}/cpu.cfs_period_us`]: '100000\n',
        [`${ROOT}/cpuset${leaf}/cpuset.effective_cpus`]: '0-3\n'
      }
      const activeAfter = {
        ...files,
        [`${ROOT}/cpu,cpuacct${leaf}/cpuacct.usage`]: '1500000000\n'
      }
      expect(await sampleWith(files, activeAfter)).toEqual({
        containerCpuUsagePercent: 25,
        containerCpuLimitCores: 2,
        containerCpuLimitBasis: 'cgroup-v1-quota'
      })
      expect(await sampleWith(files, files)).toEqual({
        containerCpuUsagePercent: 0,
        containerCpuLimitCores: 2,
        containerCpuLimitBasis: 'cgroup-v1-quota'
      })
    }
  )

  it('keeps Podman and LXC v1 guests working with root and runtime boundary paths', async () => {
    const podmanRoot = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/\n3:cpuset:/\n',
      '/proc/1/environ': 'container=podman\0',
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/mountinfo': v1Mountinfo,
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/cpuset.effective_cpus`]: '0-3\n'
    }
    const podmanAfter = {
      ...podmanRoot,
      [`${ROOT}/cpu,cpuacct/cpuacct.usage`]: '1500000000\n'
    }
    expect(await sampleWith(podmanRoot, podmanAfter)).toEqual({
      containerCpuUsagePercent: 25,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })

    const lxcBoundary = {
      '/proc/1/cgroup': '7:cpu,cpuacct:/lxc/demo\n3:cpuset:/lxc/demo\n',
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/self/mountinfo': v1Mountinfo,
      [`${ROOT}/cpu,cpuacct/lxc/demo/cpuacct.usage`]: '1000000000\n',
      [`${ROOT}/cpu,cpuacct/lxc/demo/cpu.cfs_quota_us`]: '200000\n',
      [`${ROOT}/cpu,cpuacct/lxc/demo/cpu.cfs_period_us`]: '100000\n',
      [`${ROOT}/cpuset/lxc/demo/cpuset.effective_cpus`]: '0-3\n'
    }
    const lxcAfter = {
      ...lxcBoundary,
      [`${ROOT}/cpu,cpuacct/lxc/demo/cpuacct.usage`]: '1500000000\n'
    }
    expect(await sampleWith(lxcBoundary, lxcAfter)).toEqual({
      containerCpuUsagePercent: 25,
      containerCpuLimitCores: 2,
      containerCpuLimitBasis: 'cgroup-v1-quota'
    })
  })

  it('fails closed instead of inflating usage when the final v1 counter read is slow', async () => {
    // Constant 25% of 2 cores over a 100ms window. A late end read returns a counter that
    // covers more wall time than the timestamp taken before it (100ms late would read 50%).
    const files = v1Files()
    const usageFile = '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage'
    const run = async (readDelayNs: bigint, usageAfter: bigint) => {
      let nowNs = 0n
      let finishing = false
      const slow: ContainerCpuDeps = {
        platform: 'linux',
        readFile: async (filePath: string) => {
          if (finishing && filePath === usageFile) {
            nowNs += readDelayNs
            return `${usageAfter}\n`
          }
          const content = files[filePath]
          if (content === undefined) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return content
        },
        readLink: async (linkPath: string) => linkTargetOf(files, linkPath),
        exists: async () => false,
        nowNs: () => nowNs
      }
      const probe = await beginContainerCpuSample(slow)
      finishing = true
      nowNs = 100_000_000n
      return (await finishContainerCpuSample(probe!, slow)).containerCpuUsagePercent
    }
    expect(await run(100_000_000n, 1_100_000_000n)).toBeNull()
    // A 4ms read is placed at its midpoint: 51ms of CPU over 102ms on 2 cores is still 25%.
    expect(await run(4_000_000n, 1_051_000_000n)).toBe(25)
  })

  it.each(['0x30d40', '2e5', '+200000', '200000.0'])(
    'rejects the non-decimal v1 quota %s instead of coercing it',
    async (quota) => {
      const before = v1Files({
        '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.cfs_quota_us': `${quota}\n`
      })
      const after = {
        ...before,
        '/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpuacct.usage': '2500000000\n'
      }
      expect((await sampleWith(before, after))?.containerCpuUsagePercent).toBeNull()
    }
  )
})
