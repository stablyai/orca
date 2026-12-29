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

async function sampleWith(beforeFiles: Record<string, string>, afterFiles: Record<string, string>) {
  let phase: 'before' | 'after' = 'before'
  const baseDeps: ContainerCpuDeps = {
    platform: 'linux',
    readFile: async (filePath: string) => {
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
    const files = v1Files()
    const readFile = async (filePath: string): Promise<string> => {
      if (filePath.endsWith('cpu.cfs_quota_us')) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      const content = files[filePath]
      if (content === undefined) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return content
    }
    const base: ContainerCpuDeps = {
      platform: 'linux',
      readFile,
      readLink: async (linkPath: string) => linkTargetOf(files, linkPath),
      exists: async () => false,
      nowNs: () => 0n
    }
    const probe = await beginContainerCpuSample(base)
    expect(probe).toBeDefined()
    const sample = await finishContainerCpuSample(probe!, base)
    expect(sample.containerCpuUsagePercent).toBeNull()
  })
})
