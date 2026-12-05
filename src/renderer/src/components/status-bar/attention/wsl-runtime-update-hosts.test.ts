import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { ORCAD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
  type WslHostStatus
} from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslRuntimeUpdatesNotice } from './attention-update-notices'
import { pendingWslRuntimeUpdateHostIds } from './wsl-runtime-update-hosts'

const t: Translate = (_key, fallback, options) =>
  options?.count === 1 && typeof options.defaultValue_one === 'string'
    ? options.defaultValue_one.replace('{{count}}', '1')
    : fallback.replace('{{count}}', String(options?.count ?? ''))

const host = (id: string, kind: 'wsl' | null = 'wsl') =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only id and orcadDeployment
  ({ id, name: id, orcadDeployment: kind ? { kind, distro: id } : null }) as never

const deferred = (environmentId: string, code: string): WslHostStatus => ({
  environmentId,
  distro: environmentId,
  state: 'ready',
  detail: null,
  deferredUpdate: { candidateVersion: '2.0.0', code, reason: 'live terminals', forceable: true }
})

const state = (statuses: WslHostStatus[], files: 'present' | 'missing' = 'present') => ({
  runtimeEnvironments: [host('a'), host('b'), host('c'), host('d'), host('ssh', null)],
  wslHostStatuses: Object.fromEntries(statuses.map((status) => [status.environmentId, status])),
  wslHostServerFiles: files
})

describe('pendingWslRuntimeUpdateHostIds', () => {
  const statuses = [
    deferred('a', ORCAD_UPDATE_TERMINALS_RUNNING_CODE),
    deferred('b', ORCAD_HOST_NEWER_DEFERRAL_CODE),
    deferred('c', ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE),
    { environmentId: 'd', distro: 'd', state: 'ready', detail: null, deferredUpdate: null },
    deferred('ssh', ORCAD_UPDATE_TERMINALS_RUNNING_CODE)
  ] satisfies WslHostStatus[]

  it('counts only WSL hosts whose deferral Update can apply', () => {
    expect(pendingWslRuntimeUpdateHostIds(state(statuses), true)).toEqual(['a'])
  })

  it('counts nothing while WSL hosts are unavailable, as their rows hide the deferral', () => {
    expect(pendingWslRuntimeUpdateHostIds(state(statuses), false)).toEqual([])
    expect(pendingWslRuntimeUpdateHostIds(state(statuses, 'missing'), true)).toEqual([])
  })
})

describe('wslRuntimeUpdatesNotice', () => {
  it('stays out of the pill with nothing deferred', () => {
    expect(wslRuntimeUpdatesNotice([], t)).toBeNull()
  })

  it('counts each deferred host as one waiting update', () => {
    const notice = wslRuntimeUpdatesNotice(['a', 'b'], t)
    expect(notice).toMatchObject({ id: 'wsl-runtime', count: 2, status: '2 updates deferred' })
    expect(wslRuntimeUpdatesNotice(['a'], t)?.status).toBe('1 update deferred')
  })
})
