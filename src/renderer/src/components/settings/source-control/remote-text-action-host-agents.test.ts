import { describe, expect, it } from 'vitest'
import {
  readRemoteTextActionHostAgents,
  remoteTextActionHostAgentProps
} from './remote-text-action-host-agents'

describe('readRemoteTextActionHostAgents', () => {
  it('reads the host default and keeps valid disabled agents', () => {
    expect(
      readRemoteTextActionHostAgents({
        defaultTuiAgent: 'codex',
        disabledTuiAgents: ['cursor', 'not-an-agent', 'claude']
      })
    ).toEqual({ defaultTuiAgent: 'codex', disabledTuiAgents: ['cursor', 'claude'] })
  })

  it('keeps an explicit blank default and an empty disabled list', () => {
    expect(readRemoteTextActionHostAgents({ defaultTuiAgent: 'blank', disabledTuiAgents: [] })).toEqual({
      defaultTuiAgent: 'blank',
      disabledTuiAgents: []
    })
  })

  it('leaves older hosts without either field on the local fallback', () => {
    expect(readRemoteTextActionHostAgents({})).toBeUndefined()
  })
})

describe('remoteTextActionHostAgentProps', () => {
  it('passes the host values for a selected environment', () => {
    expect(
      remoteTextActionHostAgentProps('env-linux', {
        defaultTuiAgent: 'codex',
        disabledTuiAgents: ['cursor']
      })
    ).toEqual({ hostDefaultTuiAgent: 'codex', hostDisabledTuiAgents: ['cursor'] })
  })

  it('keeps the local fallback while the host has not reported its values', () => {
    expect(remoteTextActionHostAgentProps('env-linux', undefined)).toEqual({})
    expect(
      remoteTextActionHostAgentProps(undefined, {
        defaultTuiAgent: 'codex',
        disabledTuiAgents: []
      })
    ).toEqual({})
  })
})
