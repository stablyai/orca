import { afterEach, describe, expect, it } from 'vitest'
import { setKnownLocalDaemonPidReader } from '../../memory/local-daemon-pid'
import { buildLinuxOomKillDetails } from './linux-oom-kill-attribution'
import {
  parseCgroupV2Path,
  parseKeyedCounter,
  parseMemoryPressureStall,
  readLinuxOomKillCounters,
  setLinuxOomKillFileReaderForTest
} from './linux-oom-kill-reader'
import {
  captureLinuxOomKillDetailsAtIncident,
  resetLinuxOomKillBaselinesForTest,
  samplePreGoneSystemMemory
} from './pre-gone-host-memory'

const SCOPE = '/user.slice/user-1000.slice/user@1000.service/app.slice/orca.scope'
const DAEMON_SCOPE = '/user.slice/user-1000.slice/user@1000.service/app.slice/orca-daemon-n1.scope'
const DAEMON_PID = 4242

function fakeHost(state: {
  hostKills?: number
  cgroupKills?: number
  cgroupGroupKills?: number
  selfCgroup?: string
  namespaceRoot?: boolean
  rootMemCurrentErrorCode?: string
  memoryMax?: string | null
  sliceLocalOomEvents?: number
  userSliceMemoryMax?: string | null
  userSliceLocalOomEvents?: number
  daemonCgroup?: string
  daemonKills?: number
  daemonGroupKills?: number
  hostPsi?: string
  cgroupPsi?: string
}) {
  return async (filePath: string): Promise<string | undefined> => {
    const scopeDir = state.namespaceRoot ? '/sys/fs/cgroup' : `/sys/fs/cgroup${SCOPE}`
    if (filePath === '/sys/fs/cgroup/memory.current') {
      if (state.rootMemCurrentErrorCode) {
        throw Object.assign(new Error(state.rootMemCurrentErrorCode), {
          code: state.rootMemCurrentErrorCode
        })
      }
      return state.namespaceRoot ? '500000000\n' : undefined
    }
    switch (filePath) {
      case '/proc/vmstat':
        return state.hostKills === undefined
          ? undefined
          : `pgfault 123\noom_kill ${state.hostKills}\npgmajfault 4\n`
      case '/proc/self/cgroup':
        return state.selfCgroup ?? `0::${SCOPE}\n`
      case `${scopeDir}/memory.current`:
        return '500000000\n'
      case `${scopeDir}/memory.events`:
        return state.cgroupKills === undefined && state.cgroupGroupKills === undefined
          ? undefined
          : `low 0\nhigh 0\nmax 12\noom 1\noom_kill ${state.cgroupKills ?? 0}\noom_group_kill ${state.cgroupGroupKills ?? 0}\n`
      case `${scopeDir}/memory.max`:
        return state.namespaceRoot ? (state.memoryMax ?? 'max\n') : 'max\n'
      case `${scopeDir}/memory.events.local`:
        return `max 0\noom ${state.namespaceRoot ? (state.sliceLocalOomEvents ?? 0) : 0}\n`
      case `${scopeDir}/memory.pressure`:
        return (
          state.cgroupPsi ??
          'some avg10=12.50 avg60=3.00 avg300=1.00 total=10\nfull avg10=8.25 avg60=1.50 avg300=0.50 total=5\n'
        )
      case '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/memory.max':
      case '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/memory.max':
        return 'max\n'
      case '/sys/fs/cgroup/user.slice/user-1000.slice/memory.max':
        return state.memoryMax === null ? undefined : (state.memoryMax ?? 'max\n')
      case '/sys/fs/cgroup/user.slice/user-1000.slice/memory.events.local':
        return `max 0\noom ${state.sliceLocalOomEvents ?? 0}\n`
      case '/sys/fs/cgroup/user.slice/memory.max':
        return state.userSliceMemoryMax === null ? undefined : (state.userSliceMemoryMax ?? 'max\n')
      case '/sys/fs/cgroup/user.slice/memory.events.local':
        return `max 0\noom ${state.userSliceLocalOomEvents ?? 0}\n`
      case `/proc/${DAEMON_PID}/cgroup`:
        return state.daemonCgroup ? `0::${state.daemonCgroup}\n` : undefined
      case `/sys/fs/cgroup${DAEMON_SCOPE}/memory.events`:
        return `oom 0\noom_kill ${state.daemonKills ?? 0}\noom_group_kill ${state.daemonGroupKills ?? 0}\n`
      case '/proc/pressure/memory':
        return (
          state.hostPsi ??
          'some avg10=42.50 avg60=10.00 avg300=2.00 total=1\nfull avg10=30.00 avg60=5.00 avg300=1.00 total=1\n'
        )
      default:
        return undefined
    }
  }
}

afterEach(() => {
  setLinuxOomKillFileReaderForTest(null)
  setKnownLocalDaemonPidReader(() => null)
  resetLinuxOomKillBaselinesForTest()
})

describe('Linux OOM parsers', () => {
  it('parses cgroup v2 paths, keyed counters, and PSI averages', () => {
    expect(parseCgroupV2Path('4:memory:/v1\n0::/user.slice/orca.scope\n')).toBe(
      '/user.slice/orca.scope'
    )
    expect(parseCgroupV2Path('4:memory:/v1\n')).toBeUndefined()
    expect(parseKeyedCounter('oom 5\noom_kill 2\noom_group_kill 1\n', 'oom_kill')).toBe(2)
    expect(parseKeyedCounter('oom 5\noom_kill 2\noom_group_kill 1\n', 'oom_group_kill')).toBe(1)
    expect(
      parseMemoryPressureStall(
        'some avg10=42.50 avg60=10.00 avg300=2.00 total=1\nfull avg10=30.00 avg60=5.00 avg300=1.00 total=1\n'
      )
    ).toEqual({ someAvg10: 42.5, someAvg60: 10, fullAvg10: 30, fullAvg60: 5 })
  })
})

describe('readLinuxOomKillCounters', () => {
  it('returns null off Linux', async () => {
    setLinuxOomKillFileReaderForTest(fakeHost({ hostKills: 1, cgroupKills: 1 }), 'darwin')
    expect(await readLinuxOomKillCounters()).toBeNull()
  })

  it('reads host, cgroup oom_kill/oom_group_kill, ancestor memory.max, daemon scope, and PSI', async () => {
    setKnownLocalDaemonPidReader(() => DAEMON_PID)
    setLinuxOomKillFileReaderForTest(
      fakeHost({
        hostKills: 3,
        cgroupKills: 1,
        cgroupGroupKills: 0,
        memoryMax: `${4 * 1024 * 1024 * 1024}\n`,
        sliceLocalOomEvents: 2,
        daemonCgroup: DAEMON_SCOPE,
        daemonKills: 2,
        daemonGroupKills: 1
      }),
      'linux'
    )
    expect(await readLinuxOomKillCounters()).toEqual({
      vmstatOomKill: 3,
      cgroupDir: `/sys/fs/cgroup${SCOPE}`,
      cgroupOomKill: 1,
      cgroupOomGroupKill: 0,
      cgroupLeafKind: 'orca',
      chainReachesRoot: true,
      daemonSharesCgroup: false,
      daemonCgroupPath: DAEMON_SCOPE,
      daemonCgroupOomKill: 2,
      daemonCgroupOomGroupKill: 1,
      cgroupMemoryMaxMB: 4096,
      memoryLimits: [
        { dir: '/sys/fs/cgroup/user.slice/user-1000.slice', maxMB: 4096, localOomEvents: 2 }
      ],
      hostMemoryPressure: { someAvg10: 42.5, someAvg60: 10, fullAvg10: 30, fullAvg60: 5 },
      cgroupMemoryPressure: { someAvg10: 12.5, someAvg60: 3, fullAvg10: 8.25, fullAvg60: 1.5 }
    })
  })

  it('falls back to mount root in a cgroup namespace and marks limits incomplete', async () => {
    setLinuxOomKillFileReaderForTest(
      fakeHost({
        hostKills: 0,
        cgroupKills: 0,
        namespaceRoot: true,
        memoryMax: 'max\n'
      }),
      'linux'
    )
    expect(await readLinuxOomKillCounters()).toMatchObject({
      cgroupOomKill: 0,
      chainReachesRoot: false,
      memoryLimitsIncomplete: true
    })
  })

  it('marks limits incomplete when a non-root ancestor memory.max is unreadable', async () => {
    setLinuxOomKillFileReaderForTest(
      fakeHost({
        hostKills: 1,
        cgroupKills: 1,
        userSliceMemoryMax: null
      }),
      'linux'
    )
    expect(await readLinuxOomKillCounters()).toMatchObject({
      chainReachesRoot: true,
      memoryLimitsIncomplete: true
    })
  })

  it('does not treat EACCES or EIO on mount-root memory.current as machine root', async () => {
    for (const code of ['EACCES', 'EIO']) {
      setLinuxOomKillFileReaderForTest(
        fakeHost({
          hostKills: 1,
          cgroupKills: 1,
          rootMemCurrentErrorCode: code
        }),
        'linux'
      )
      expect(await readLinuxOomKillCounters()).toMatchObject({
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        chainReachesRoot: false,
        memoryLimitsIncomplete: true
      })
    }
  })
})

describe('buildLinuxOomKillDetails', () => {
  it('attributes an Orca cgroup memcg-limit kill with pre-gone host and cgroup PSI', () => {
    const details = buildLinuxOomKillDetails(
      {
        vmstatOomKill: 5,
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 0,
        cgroupOomGroupKill: 0,
        cgroupMemoryMaxMB: 600,
        chainReachesRoot: true,
        memoryLimits: [{ dir: '/s', maxMB: 600, localOomEvents: 3 }],
        hostMemoryPressure: { someAvg10: 61, fullAvg10: 40 },
        cgroupMemoryPressure: { fullAvg10: 55 }
      },
      12_000,
      {
        vmstatOomKill: 6,
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 1,
        cgroupOomGroupKill: 1,
        cgroupLeafKind: 'orca',
        cgroupMemoryMaxMB: 600,
        chainReachesRoot: true,
        memoryLimits: [{ dir: '/s', maxMB: 600, localOomEvents: 4 }]
      }
    )
    expect(details).toEqual({
      linuxOomKillBaselineAgeMs: 12_000,
      linuxOomKillHostDelta: 1,
      linuxOomKillCgroupDelta: 1,
      linuxOomKillCgroupGroupDelta: 1,
      linuxOomKillCgroupLeafKind: 'orca',
      linuxOomKillVerdict: 'orca-cgroup-oom-kill',
      linuxOomKillScope: 'memcg-limit',
      linuxCgroupMemoryMaxMB: 600,
      linuxCgroupChainReachesRoot: true,
      linuxMemoryPressurePreGoneSomeAvg10: 61,
      linuxMemoryPressurePreGoneFullAvg10: 40,
      linuxMemoryPressurePreGoneCgroupFullAvg10: 55
    })
  })

  it('does not claim no-kernel-oom-kill when /proc/vmstat is unreadable', () => {
    const details = buildLinuxOomKillDetails(
      { cgroupDir: `/sys/fs/cgroup${SCOPE}`, cgroupOomKill: 0 },
      5_000,
      {
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 0,
        cgroupLeafKind: 'orca'
      }
    )
    expect(details.linuxOomKillCgroupDelta).toBe(0)
    expect(details.linuxOomKillVerdict).toBeUndefined()
  })

  it('does not infer global scope when ancestor limits were incomplete', () => {
    const details = buildLinuxOomKillDetails(
      { vmstatOomKill: 1, cgroupDir: `/sys/fs/cgroup${SCOPE}`, cgroupOomKill: 0 },
      5_000,
      {
        vmstatOomKill: 2,
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 1,
        cgroupLeafKind: 'orca',
        memoryLimitsIncomplete: true
      }
    )
    expect(details.linuxOomKillVerdict).toBe('orca-cgroup-oom-kill')
    expect(details.linuxOomKillScope).toBeUndefined()
  })

  it('omits global scope when a previously limited ancestor is no longer listed in current limits', () => {
    const details = buildLinuxOomKillDetails(
      {
        vmstatOomKill: 1,
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 0,
        memoryLimits: [
          { dir: '/sys/fs/cgroup/user.slice/user-1000.slice', maxMB: 4096, localOomEvents: 0 }
        ]
      },
      5_000,
      {
        vmstatOomKill: 2,
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 1,
        cgroupLeafKind: 'orca'
      }
    )
    expect(details.linuxOomKillVerdict).toBe('orca-cgroup-oom-kill')
    expect(details.linuxOomKillScope).toBeUndefined()
  })

  it('omits main-cgroup deltas while keeping host evidence when main moved cgroups', () => {
    const details = buildLinuxOomKillDetails(
      {
        vmstatOomKill: 4,
        cgroupDir: `/sys/fs/cgroup${SCOPE}`,
        cgroupOomKill: 0,
        cgroupOomGroupKill: 0
      },
      5_000,
      {
        vmstatOomKill: 5,
        cgroupDir:
          '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/orca-2.scope',
        cgroupOomKill: 3,
        cgroupOomGroupKill: 1,
        cgroupLeafKind: 'orca'
      }
    )
    expect(details.linuxOomKillHostDelta).toBe(1)
    expect(details.linuxOomKillCgroupDelta).toBeUndefined()
    expect(details.linuxOomKillCgroupGroupDelta).toBeUndefined()
    expect(details.linuxOomKillVerdict).toBe('host-oom-kill-unattributed')
  })

  it('preserves daemon-cgroup-oom-kill evidence even when host and main cgroup counts are unreadable', () => {
    const details = buildLinuxOomKillDetails(
      { daemonCgroupPath: DAEMON_SCOPE, daemonCgroupOomKill: 0 },
      5_000,
      { daemonCgroupPath: DAEMON_SCOPE, daemonCgroupOomKill: 1 }
    )
    expect(details).toMatchObject({
      linuxOomKillDaemonCgroupDelta: 1,
      linuxOomKillVerdict: 'daemon-cgroup-oom-kill'
    })
  })

  it('retains two baselines so a tick between kill and gone event cannot hide the delta', async () => {
    const state = { hostKills: 10, cgroupKills: 0, cgroupGroupKills: 0 }
    setLinuxOomKillFileReaderForTest(fakeHost(state), 'linux')

    await samplePreGoneSystemMemory(10_000)
    // Kill happens, then a tick lands before the delayed process-gone event.
    state.hostKills = 11
    state.cgroupKills = 1
    await samplePreGoneSystemMemory(20_000)

    const details = await captureLinuxOomKillDetailsAtIncident(20_500)
    expect(details).toMatchObject({
      linuxOomKillBaselineAgeMs: 10_500,
      linuxOomKillHostDelta: 1,
      linuxOomKillCgroupDelta: 1,
      linuxOomKillVerdict: 'orca-cgroup-oom-kill',
      linuxOomKillScope: 'global'
    })
  })
})
