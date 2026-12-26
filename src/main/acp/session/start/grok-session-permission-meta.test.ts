import { describe, expect, it } from 'vitest'
import { GROK_LAUNCH_SPEC } from '../../../agent-acp/acp-launch-registry'
import { applyAcpPermission, assertAcpSessionPermissionAvailable } from './acp-session-permission'
import { acpSessionOpenFields } from '../../launch/acp-session-meta'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import {
  acpModeTakesLive,
  type LivePermissionSession
} from '../../options/acp-live-permission-mode'
import { acpPermissionModeRequiresAcquisition } from '../../options/acp-deferred-permission-mode'
import { agentCliInstallationProblemOf } from '../../../native-chat/agent-launch/agent-cli-installation-error'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

describe('Grok ACP session permission metadata', () => {
  it('sends autoMode on new and resumed sessions without granting bypass permissions', () => {
    expect(
      acpSessionOpenFields(
        { spec: GROK_LAUNCH_SPEC, permissionMode: 'auto', fullAccess: false },
        undefined,
        false,
        false
      )
    ).toEqual({ _meta: { autoMode: true } })
    expect(
      acpSessionOpenFields(
        { spec: GROK_LAUNCH_SPEC, permissionMode: 'auto', fullAccess: false },
        undefined,
        false,
        true
      )
    ).toEqual({ _meta: { autoMode: true } })
    expect(
      acpSessionOpenFields(
        { spec: GROK_LAUNCH_SPEC, permissionMode: 'full-access', fullAccess: true },
        undefined,
        false,
        false
      )
    ).toEqual({ _meta: { autoMode: false } })
  })

  it('reports the applied mode and gives a clear refusal for old or unknown Grok versions', () => {
    const applied = new Map<string, string>()
    applyAcpPermission(applied, GROK_LAUNCH_SPEC, false, 'auto')
    expect(applied.get('permissionMode')).toBe('auto')
    expect(() =>
      assertAcpSessionPermissionAvailable('grok', 'auto', '2.0.25', undefined)
    ).not.toThrow()

    let oldProblem: ReturnType<typeof agentCliInstallationProblemOf>
    try {
      assertAcpSessionPermissionAvailable('grok', 'auto', '2.0.24', undefined)
    } catch (error) {
      oldProblem = agentCliInstallationProblemOf(error)
    }
    expect(oldProblem).toEqual({
      agent: 'grok',
      installedVersion: '2.0.24',
      minimumVersion: '2.0.25'
    })

    let unknownRefusal: AgentSessionAcquisitionRefusal | undefined
    try {
      assertAcpSessionPermissionAvailable('grok', 'auto', undefined, undefined)
    } catch (error) {
      unknownRefusal = error instanceof AgentSessionAcquisitionRefusal ? error : undefined
    }
    expect(unknownRefusal?.reason).toBe('autoPermissionUnavailable')
  })

  it('reacquires a kept Grok chat launched in Auto before switching to Ask', () => {
    const options = new AcpStructuredOptions(GROK_LAUNCH_SPEC.dialect)
    applyAcpPermission(options.applied, GROK_LAUNCH_SPEC, false, 'auto')
    const session = {
      spec: GROK_LAUNCH_SPEC,
      connection: { kept: { agentExited: false } },
      options,
      permissionModes: undefined,
      permission: 'auto',
      launchArgsGrantFullAccess: false,
      turns: { running: false }
    } as unknown as LivePermissionSession & { turns: { readonly running: boolean } }

    expect(acpModeTakesLive(session, 'ask')).toBe(false)
    expect(acpPermissionModeRequiresAcquisition(session, 'ask')).toBe(true)
    expect(
      acpSessionOpenFields({ spec: GROK_LAUNCH_SPEC, fullAccess: false }, undefined, false, true, {
        permissionMode: 'ask'
      })
    ).toEqual({ _meta: { autoMode: false } })
  })
})
