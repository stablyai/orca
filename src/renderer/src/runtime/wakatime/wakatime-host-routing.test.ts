import { describe, expect, it } from 'vitest'
import type { WakaTimeActivityEvent } from '../../../../shared/wakatime/wakatime-types'
import {
  partitionWakaTimeOpenProjects,
  resolveActiveWakaTimeTarget,
  resolveWakaTimeActivityRoute
} from './wakatime-host-routing'

const baseEvent: WakaTimeActivityEvent = {
  entity: '/home/dev/repo/src/index.ts',
  entityType: 'file',
  category: 'coding',
  source: 'editor',
  project: 'repo',
  projectFolder: '/home/dev/repo',
  isRemote: true
}

describe('wakatime host routing', () => {
  it('routes remote workspace activity exclusively to configured remote host with isRemote=false', () => {
    const routed = resolveWakaTimeActivityRoute(
      baseEvent,
      'env-remote',
      (id) => id === 'env-remote'
    )
    expect(routed.target).toEqual({ kind: 'environment', environmentId: 'env-remote' })
    expect(routed.event.isRemote).toBe(false)
    expect(routed.event.projectFolder).toBe('/home/dev/repo')
  })

  it('falls back to local host with isRemote=true when remote host has no WakaTime configured', () => {
    const routed = resolveWakaTimeActivityRoute(baseEvent, 'env-remote', () => false)
    expect(routed.target).toEqual({ kind: 'local' })
    expect(routed.event.isRemote).toBe(true)
  })

  it('routes direct SSH workspace activity to local host with isRemote=true', () => {
    const routed = resolveWakaTimeActivityRoute(baseEvent, undefined, () => true)
    expect(routed.target).toEqual({ kind: 'local' })
    expect(routed.event.isRemote).toBe(true)
  })

  it('routes local workspace activity to local host with isRemote=false', () => {
    const localEvent: WakaTimeActivityEvent = { ...baseEvent, isRemote: false }
    const routed = resolveWakaTimeActivityRoute(localEvent, undefined, () => true)
    expect(routed.target).toEqual({ kind: 'local' })
    expect(routed.event.isRemote).toBe(false)
  })

  it('partitions open projects across local and remote hosts without duplication', () => {
    const partitioned = partitionWakaTimeOpenProjects(
      [
        { project: 'local-app', projectFolder: '/Users/dev/app', isRemote: false },
        {
          project: 'remote-owned',
          projectFolder: '/home/dev/api',
          isRemote: true,
          environmentId: 'env-owned'
        },
        {
          project: 'remote-fallback',
          projectFolder: '/home/dev/web',
          isRemote: true,
          environmentId: 'env-unconfigured'
        },
        { project: 'ssh-direct', projectFolder: '/srv/worker', isRemote: true }
      ],
      (id) => id === 'env-owned'
    )

    expect(partitioned.localProjects).toEqual([
      { project: 'local-app', projectFolder: '/Users/dev/app', isRemote: false },
      {
        project: 'remote-fallback',
        projectFolder: '/home/dev/web',
        isRemote: true,
        hostId: 'env-unconfigured'
      },
      { project: 'ssh-direct', projectFolder: '/srv/worker', isRemote: true }
    ])
    expect(partitioned.remoteProjectsByEnvironmentId.get('env-owned')).toEqual([
      { project: 'remote-owned', projectFolder: '/home/dev/api', isRemote: false }
    ])
    expect(partitioned.remoteProjectsByEnvironmentId.has('env-unconfigured')).toBe(false)
  })

  it('strips browser URL paths before routing to a domain-only remote host', () => {
    const browserEvent: WakaTimeActivityEvent = {
      entity: 'https://docs.example.com/private/path?token=123',
      entityType: 'url',
      category: 'browsing',
      source: 'browser',
      isRemote: true
    }

    const domainRouted = resolveWakaTimeActivityRoute(
      browserEvent,
      'env-1',
      () => true,
      () => 'domain'
    )
    expect(domainRouted.event.entity).toBe('docs.example.com')
    expect(domainRouted.event.entityType).toBe('domain')

    const urlRouted = resolveWakaTimeActivityRoute(
      browserEvent,
      'env-1',
      () => true,
      () => 'url'
    )
    expect(urlRouted.event.entity).toBe('https://docs.example.com/private/path?token=123')
    expect(urlRouted.event.entityType).toBe('url')
  })

  it('resolves active display target to configured remote host or falls back to local', () => {
    expect(resolveActiveWakaTimeTarget('env-owned', (id) => id === 'env-owned')).toEqual({
      kind: 'environment',
      environmentId: 'env-owned'
    })
    expect(resolveActiveWakaTimeTarget('env-unconfigured', (id) => id === 'env-owned')).toEqual({
      kind: 'local'
    })
    expect(resolveActiveWakaTimeTarget(null, () => true)).toEqual({ kind: 'local' })
  })
})
