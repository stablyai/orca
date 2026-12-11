import { describe, expect, it } from 'vitest'
import {
  acpAnswersRequests,
  acpLaunchPermission,
  assertAutoPermissionOffered,
  resolveAcpPermissionModeSpec
} from '../acp/launch/acp-launch-permission-modes'
import { applyAcpPermissionModeWithDeferral } from '../acp/options/acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  type LivePermissionSession
} from '../acp/options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { agentCliInstallationProblemOf } from '../native-chat/agent-launch/agent-cli-installation-error'
import { agentChatPermissionModes } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { QODER_CN_LAUNCH_SPEC } from './qoder-cn-acp-launch-spec'

const modeSelector = (current: string, values: string[]) => [
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select' as const,
    currentValue: current,
    options: values.map((value) => ({ value, name: value }))
  }
]

describe('Qoder CN permission modes', () => {
  it('offers Ask, Accept edits, Approve for me and Full access, mapped to Qoder modes', () => {
    expect(agentChatPermissionModes('qoder-cn')?.modes).toEqual([
      'ask',
      'accept-edits',
      'auto',
      'full-access'
    ])
    const { values } = QODER_CN_LAUNCH_SPEC.permissionModeConfig ?? {}
    expect(values).toEqual({
      ask: 'default',
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'yolo'
    })
  })

  it('refuses auto, rather than upgrading it, when the session does not offer the mode', () => {
    const offered = modeSelector('default', ['default', 'acceptEdits', 'auto', 'yolo'])
    expect(() => assertAutoPermissionOffered(offered, 'mode', 'auto', 'Qoder CLI CN')).not.toThrow()
    const withoutAuto = modeSelector('default', ['default', 'acceptEdits', 'yolo'])
    expect(() => assertAutoPermissionOffered(withoutAuto, 'mode', 'auto', 'Qoder CLI CN')).toThrow(
      'Qoder CLI CN did not offer auto'
    )
    expect(QODER_CN_LAUNCH_SPEC.permissionModeConfig?.checkAutoOffered).toBe(true)
  })

  it('keeps builds before 1.1.109 on Orca-answered Ask/Full access and refuses auto there', () => {
    const old = resolveAcpPermissionModeSpec(QODER_CN_LAUNCH_SPEC, '1.1.73', 'full-access', true)
    expect(old.permissionModeConfig).toBeUndefined()
    expect(acpAnswersRequests(old)).toBe(true)
    let refusal: unknown
    try {
      resolveAcpPermissionModeSpec(QODER_CN_LAUNCH_SPEC, '1.1.73', 'auto', true)
    } catch (error) {
      refusal = error
    }
    expect(agentCliInstallationProblemOf(refusal)).toEqual({
      agent: 'qoder-cn',
      installedVersion: '1.1.73',
      minimumVersion: '1.1.109'
    })
    expect(
      resolveAcpPermissionModeSpec(QODER_CN_LAUNCH_SPEC, '1.1.109', 'auto', true)
        .permissionModeConfig
    ).toBeDefined()
  })

  it('writes Full access as yolo and Approve for me as auto live, without a restart', async () => {
    const spec = QODER_CN_LAUNCH_SPEC
    const writes: string[] = []
    const options = new AcpStructuredOptions(spec.dialect)
    const choices = ['default', 'acceptEdits', 'auto', 'yolo']
    options.adoptConfigOptions(modeSelector('default', choices))
    const session: LivePermissionSession = {
      spec,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the live write reads only kept and setConfigOption.
      connection: {
        kept: { agentExited: false },
        setConfigOption: async (_id: string, value: string) => {
          writes.push(value)
          return { configOptions: modeSelector(value, choices) }
        }
      } as unknown as LivePermissionSession['connection'],
      options,
      ...acpLaunchPermission(spec, false, 'ask')
    }
    expect(session.permissionModes).toEqual(spec.permissionModeConfig?.values)
    expect(acpModeTakesLive(session, 'full-access')).toBe(true)
    expect(acpModeTakesLive(session, 'auto')).toBe(true)

    await applyAcpPermissionModeWithDeferral(session, 'full-access', { timeoutMs: 1_000 })
    await applyAcpPermissionModeWithDeferral(session, 'auto', { timeoutMs: 1_000 })
    expect(writes).toEqual(['yolo', 'auto'])
    expect(session.permission).toBe('auto')
  })

  it('below 1.1.109 drops the mode config, so Ask and Full access stay Orca-answered and nothing is upgraded', async () => {
    const legacy = resolveAcpPermissionModeSpec(
      QODER_CN_LAUNCH_SPEC,
      '1.1.73',
      'accept-edits',
      true
    )
    expect(legacy.permissionModeConfig).toBeUndefined()
    expect(acpLaunchPermission(legacy, false, 'full-access').permissionModes).toBeUndefined()
    expect(acpAnswersRequests(legacy)).toBe(true)
    const session: LivePermissionSession = {
      spec: legacy,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpModeTakesLive reads only connection.kept on this branch.
      connection: { kept: { agentExited: false } } as LivePermissionSession['connection'],
      options: new AcpStructuredOptions(legacy.dialect),
      permissionModes: undefined,
      permission: 'ask',
      launchArgsGrantFullAccess: false
    }
    expect(acpModeTakesLive(session, 'full-access')).toBe(true)
    expect(acpModeTakesLive(session, 'auto')).toBe(false)
    await expect(
      applyAcpPermissionModeWithDeferral(session, 'auto', { timeoutMs: 1_000 })
    ).rejects.toThrow(/requires a restart/)
    // The agent's session modes are never written below the minimum.
    expect(session.permissionModes).toBeUndefined()
  })
})
