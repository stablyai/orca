import { describe, expect, it } from 'vitest'
import {
  beginContainerCpuSample,
  containerRuntimeBoundary,
  finishContainerCpuSample,
  type ContainerCpuDeps,
  type ContainerCpuSample
} from './container-cpu-usage'

const ROOT = '/sys/fs/cgroup'
const DENIED = Symbol('EACCES')
const INIT_NS = 'cgroup:[4026531835]'
const PRIVATE_NS = 'cgroup:[4026532178]'
const POD = '/kubepods.slice/kubepods-pod1234_5678.slice'
const LEAF = `${POD}/cri-containerd-abcdef.scope`

type Files = Record<string, string | typeof DENIED>

const UNAVAILABLE: ContainerCpuSample = {
  containerCpuUsagePercent: null,
  containerCpuLimitCores: null,
  containerCpuLimitBasis: 'unavailable'
}
const QUARTER_OF_TWO_CORES: ContainerCpuSample = {
  containerCpuUsagePercent: 25,
  containerCpuLimitCores: 2,
  containerCpuLimitBasis: 'cgroup-v2-quota'
}

function mountedAt(root: string): string {
  return `10 1 0:26 ${root} ${ROOT} rw - cgroup2 cgroup2 rw\n`
}

function cgroupDir(dir: string): Files {
  return {
    [`${dir}/cpu.stat`]: 'usage_usec 0\n',
    [`${dir}/cpu.max`]: '200000 100000\n',
    [`${dir}/cpuset.cpus.effective`]: '0-3\n'
  }
}

/** A uid=1000 worker under a root PID 1: its environ and namespace link are EACCES. */
function nonRootGuest(overrides: Files = {}): Files {
  return {
    '/proc/1/cgroup': '0::/init.scope\n',
    '/proc/1/environ': DENIED,
    '/proc/1/ns/cgroup': DENIED,
    '/proc/self/ns/cgroup': PRIVATE_NS,
    '/proc/self/mountinfo': mountedAt('/'),
    [`${ROOT}/cgroup.controllers`]: 'cpu memory\n',
    ...cgroupDir(ROOT),
    ...overrides
  }
}

/** Runs a 1s window in which `usageDir` burns `usageUsec` µs (default 500000 = 25% of 2 cores). */
async function measure(
  files: Files,
  usageDir = ROOT,
  usageUsec = 500_000
): Promise<ContainerCpuSample | undefined> {
  let finishing = false
  const read = (filePath: string): string => {
    const content = files[filePath]
    if (content === DENIED) {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    if (content === undefined) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return finishing && filePath === `${usageDir}/cpu.stat` ? `usage_usec ${usageUsec}\n` : content
  }
  const deps: ContainerCpuDeps = {
    platform: 'linux',
    readFile: async (filePath) => read(filePath),
    readLink: async (linkPath) => read(linkPath),
    exists: async (filePath) => typeof files[filePath] === 'string',
    nowNs: () => (finishing ? 1_000_000_000n : 0n)
  }
  const probe = await beginContainerCpuSample(deps)
  finishing = true
  return probe ? finishContainerCpuSample(probe, deps) : undefined
}

describe('non-root worker under a root PID 1', () => {
  it.each<[string, Files]>([
    ['LXC/LXCFS systemd guest', nonRootGuest({ '/run/systemd/container': 'lxc\n' })],
    ['Docker with PID 1 at /', nonRootGuest({ '/proc/1/cgroup': '0::/\n', '/.dockerenv': '' })],
    ['Docker running systemd', nonRootGuest({ '/.dockerenv': '' })],
    ['Podman', nonRootGuest({ '/proc/1/cgroup': '0::/\n', '/run/.containerenv': '' })]
  ])('measures the guest root in a %s', async (_name, files) => {
    expect(await measure(files)).toEqual(QUARTER_OF_TWO_CORES)
  })

  it.each<[string, Files]>([
    ['a bare host', nonRootGuest({ '/proc/self/ns/cgroup': INIT_NS })],
    [
      'a bare WSL2 host',
      nonRootGuest({ '/proc/self/ns/cgroup': INIT_NS, '/run/systemd/container': 'wsl\n' })
    ],
    [
      'a WSL2 distro whose PID 1 shares a non-init namespace',
      nonRootGuest({ '/proc/1/ns/cgroup': PRIVATE_NS, '/run/systemd/container': 'wsl\n' })
    ],
    ['an unmarked host process after unshare -C', nonRootGuest()],
    [
      'an unmarked unshare -C with an empty systemd container file',
      nonRootGuest({ '/run/systemd/container': '\n' })
    ]
  ])('omits container fields for %s', async (_name, files) => {
    expect(await measure(files)).toBeUndefined()
  })

  it.each<[string, Files]>([
    [
      'the init namespace with an unreadable PID 1 link',
      nonRootGuest({ '/proc/self/ns/cgroup': INIT_NS, '/.dockerenv': '' })
    ],
    [
      'a PID 1 namespace link that is missing rather than denied',
      (() => {
        const files = nonRootGuest({ '/.dockerenv': '' })
        delete files['/proc/1/ns/cgroup']
        return files
      })()
    ],
    [
      'a readable PID 1 link in another namespace',
      nonRootGuest({ '/proc/1/ns/cgroup': 'cgroup:[4026532999]', '/.dockerenv': '' })
    ],
    [
      'a host PID 1 outside the namespace root',
      nonRootGuest({ '/proc/1/cgroup': '0::/../../init.scope\n', '/.dockerenv': '' })
    ],
    [
      'a malformed self namespace link',
      nonRootGuest({ '/proc/self/ns/cgroup': 'cgroup', '/.dockerenv': '' })
    ]
  ])('never measures a marked container with %s', async (_name, files) => {
    expect(await measure(files)).toEqual(UNAVAILABLE)
  })
})

describe('Kubernetes Guaranteed QoS pods', () => {
  it('finds the container leaf below a Guaranteed pod slice, never the pod slice itself', () => {
    expect(containerRuntimeBoundary(POD)).toBeNull()
    expect(containerRuntimeBoundary(LEAF)).toBe(LEAF)
    expect(containerRuntimeBoundary('/kubepods/pod1234/docker-abc.scope')).toBe(
      '/kubepods/pod1234/docker-abc.scope'
    )
  })

  it.each([
    POD,
    '/kubepods/pod1234',
    '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice',
    '/kubepods/besteffort',
    // Unrecognized shapes below kubepods have no verified container leaf either.
    `${POD}/0123456789abcdef`,
    '/kubepods.slice/kubepods-guaranteed.slice'
  ])('fails closed for a marked private namespace mounted at %s', async (mountRoot) => {
    const files = nonRootGuest({
      '/proc/1/cgroup': '0::/\n',
      '/proc/1/environ': 'container=oci\0',
      '/proc/1/ns/cgroup': PRIVATE_NS,
      '/proc/self/mountinfo': mountedAt(mountRoot)
    })
    expect(await measure(files)).toEqual(UNAVAILABLE)
  })

  it('fails closed when PID 1 sits in a Guaranteed pod slice', async () => {
    const files = nonRootGuest({
      '/proc/1/cgroup': `0::${POD}\n`,
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/ns/cgroup': INIT_NS,
      '/proc/self/ns/cgroup': INIT_NS,
      ...cgroupDir(`${ROOT}${POD}`)
    })
    expect(await measure(files, `${ROOT}${POD}`)).toEqual(UNAVAILABLE)
  })

  it('measures a Guaranteed container leaf under the host cgroup namespace', async () => {
    const files = nonRootGuest({
      '/proc/1/cgroup': `0::${LEAF}\n`,
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/ns/cgroup': INIT_NS,
      '/proc/self/ns/cgroup': INIT_NS,
      [`${ROOT}/kubepods.slice/cpu.max`]: 'max 100000\n',
      [`${ROOT}${POD}/cpu.max`]: 'max 100000\n',
      ...cgroupDir(`${ROOT}${LEAF}`)
    })
    expect(await measure(files, `${ROOT}${LEAF}`)).toEqual(QUARTER_OF_TWO_CORES)
  })

  it.each([
    '/kubepods/pod1234/0123456789abcdef',
    '/kubepods/burstable/pod1234/0123456789abcdef',
    `${POD}/0123456789abcdef`,
    '/kubepods.slice/kubepods-guaranteed.slice',
    '/kubepods/burstable'
  ])(
    'fails closed for marked private v2 mount at / when PID 1 sits in unverified kubepods path %s',
    async (pid1Path) => {
      const files = nonRootGuest({
        '/proc/1/cgroup': `0::${pid1Path}\n`,
        '/proc/1/environ': 'container=oci\0',
        '/proc/1/ns/cgroup': PRIVATE_NS,
        '/proc/self/ns/cgroup': PRIVATE_NS,
        '/proc/self/mountinfo': mountedAt('/')
      })
      expect(await measure(files)).toEqual(UNAVAILABLE)
    }
  )

  it('fails closed when PID 1 sits in an unverified kubepods path under a slice mount', async () => {
    const sliceMount = nonRootGuest({
      '/proc/1/cgroup': '0::/kubepods/pod1234/0123456789abcdef\n',
      '/proc/1/environ': 'container=oci\0',
      '/proc/1/ns/cgroup': PRIVATE_NS,
      '/proc/self/ns/cgroup': PRIVATE_NS,
      '/proc/self/mountinfo': mountedAt('/system.slice')
    })
    expect(await measure(sliceMount)).toEqual(UNAVAILABLE)
  })

  it('fails closed when PID 1 sits in an unverified kubepods path under the host namespace', async () => {
    const hostNs = nonRootGuest({
      '/proc/1/cgroup': '0::/kubepods/pod1234/0123456789abcdef\n',
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/ns/cgroup': INIT_NS,
      '/proc/self/ns/cgroup': INIT_NS,
      '/proc/self/mountinfo': mountedAt('/')
    })
    expect(await measure(hostNs)).toEqual(UNAVAILABLE)
  })

  it.each<[string, string[]]>([
    ['/kubepods/pod1234/docker-abc.scope', ['/kubepods', '/kubepods/pod1234']],
    [
      '/kubepods/burstable/pod1234/docker-abc.scope',
      ['/kubepods', '/kubepods/burstable', '/kubepods/burstable/pod1234']
    ],
    [LEAF, ['/kubepods.slice', POD]],
    [
      '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice/cri-containerd-abcdef.scope',
      [
        '/kubepods.slice',
        '/kubepods.slice/kubepods-burstable.slice',
        '/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice'
      ]
    ]
  ])(
    'measures recognized v2 Kubernetes leaf %s for active usage and idle zero',
    async (leaf, ancestors) => {
      const ancestorMax: Files = {}
      for (const ancestor of ancestors) {
        ancestorMax[`${ROOT}${ancestor}/cpu.max`] = 'max 100000\n'
      }
      const files = nonRootGuest({
        '/proc/1/cgroup': `0::${leaf}\n`,
        '/proc/1/environ': 'container=oci\0',
        '/proc/1/ns/cgroup': PRIVATE_NS,
        '/proc/self/ns/cgroup': PRIVATE_NS,
        '/proc/self/mountinfo': mountedAt('/'),
        ...ancestorMax,
        ...cgroupDir(`${ROOT}${leaf}`)
      })
      expect(await measure(files, `${ROOT}${leaf}`, 500_000)).toEqual(QUARTER_OF_TWO_CORES)
      expect(await measure(files, `${ROOT}${leaf}`, 0)).toEqual({
        containerCpuUsagePercent: 0,
        containerCpuLimitCores: 2,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      })
    }
  )

  it('preserves Podman systemd /init.scope and LXC/Podman runtime boundary measurement', async () => {
    const podmanInitScope = nonRootGuest({
      '/proc/1/cgroup': '0::/init.scope\n',
      '/run/.containerenv': ''
    })
    expect(await measure(podmanInitScope)).toEqual(QUARTER_OF_TWO_CORES)

    const podmanScopeLeaf = '/machine.slice/libpod-abcdef123456.scope'
    const podmanHostNs = nonRootGuest({
      '/proc/1/cgroup': `0::${podmanScopeLeaf}/init.scope\n`,
      '/proc/1/environ': 'PATH=/usr/bin\0',
      '/proc/1/ns/cgroup': INIT_NS,
      '/proc/self/ns/cgroup': INIT_NS,
      [`${ROOT}/machine.slice/cpu.max`]: 'max 100000\n',
      ...cgroupDir(`${ROOT}${podmanScopeLeaf}`)
    })
    expect(await measure(podmanHostNs, `${ROOT}${podmanScopeLeaf}`)).toEqual(QUARTER_OF_TWO_CORES)
  })
})
