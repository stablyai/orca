import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  RELAYED_WSL_HOST_DETAIL,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { Translate } from '@/i18n/use-translate'
import { translateExecutionHostDetail, translateHostDisplayLabel } from './execution-host-label'

const zhHant: Record<string, string> = {
  'hosts.relayedWsl.label': '{{machine}} 上的 {{distro}}',
  'executionHost.detail.wslHost': 'WSL 主機',
  'auto.components.sidebar.hostSection.host': '主機'
}

const t = ((key: string, fallback: string, values?: Record<string, unknown>) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )) as Translate

afterEach(() => {
  setRelayedWslHosts([])
})

describe('execution-host-label relayed WSL translation', () => {
  it('translates default relayed WSL host labels while preserving custom renames', () => {
    setRelayedWslHosts([
      {
        environmentId: 'wsl-1',
        distro: 'Ubuntu',
        label: 'Ubuntu on Workstation',
        pairedEnvironmentId: 'win-1',
        pairedName: 'Workstation',
        relay: 'ready'
      }
    ])
    const id = toRuntimeExecutionHostId('wsl-1')
    expect(translateHostDisplayLabel({ id, label: 'Ubuntu on Workstation' }, t)).toBe(
      'Workstation 上的 Ubuntu'
    )
    expect(translateHostDisplayLabel({ hostId: id, label: 'My Linux Box' }, t)).toBe('My Linux Box')
  })

  it('translates WSL host detail while leaving unrelated details intact', () => {
    expect(translateExecutionHostDetail(RELAYED_WSL_HOST_DETAIL, t)).toBe('WSL 主機')
    expect(translateExecutionHostDetail('Host', t)).toBe('主機')
    expect(translateExecutionHostDetail('dev.example.com', t)).toBe('dev.example.com')
  })
})
