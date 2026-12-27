import { afterEach, expect, it } from 'vitest'
import { setAgentFullAccessPolicy } from '../../../shared/agent-launch/permissions/agent-full-access-policy'
import { resolveAcpLaunchUserOverrides } from '../../acp/launch/acp-launch-invocation'
import type { RequestPermissionRequest } from '../../acp/generated/acp-protocol.generated'
import { acpLaunchPermission } from '../../acp/launch/acp-launch-permission-modes'
import { AcpStructuredOptions } from '../../acp/options/acp-structured-options'
import { acpStructuredPermissionHandler } from '../../acp/requests/acp-structured-permission-handler'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { antigravityAgyOrcaAccountHome } from '../orca-home/antigravity-agy-orca-home'

const context = { id: 1, signal: new AbortController().signal }
const AUTO = { outcome: { outcome: 'selected', optionId: 'allow' } }
const PROMPTED = { outcome: { outcome: 'selected', optionId: 'prompted' } }
const baseRequest: RequestPermissionRequest = {
  sessionId: 'session-1',
  toolCall: { toolCallId: 'call-1', title: 'Read SKILL.md', kind: 'read', status: 'pending' },
  options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }]
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler calls only prompts.handle.
const prompts = { handle: async () => PROMPTED } as never

function modeConfig(value: string) {
  return [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select' as const,
      currentValue: value,
      options: []
    }
  ]
}

it('auto-approves only unclaimed agy permissions while running in full-access', async () => {
  const orcaHomeSpec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.specFor(
    antigravityAgyOrcaAccountHome('/tmp/orca-state')
  )!
  for (const spec of [ANTIGRAVITY_LAUNCH_SPEC, orcaHomeSpec]) {
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptConfigOptions(modeConfig('default'))
    const child = {
      lane: {},
      spec,
      options,
      ...acpLaunchPermission(spec, true, 'full-access'),
      turns: { acceptsRequests: true }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
    const onPermission = acpStructuredPermissionHandler(() => child as never, spec, prompts)

    expect(await onPermission(baseRequest, context)).toEqual(AUTO)
    expect(
      await onPermission(
        {
          ...baseRequest,
          toolCall: { toolCallId: 'interaction_1', title: 'Proceed?', status: 'pending' }
        },
        context
      )
    ).toEqual(PROMPTED)
    expect(
      await onPermission(
        {
          ...baseRequest,
          options: [
            {
              optionId: 'always',
              kind: 'allow_always',
              name: 'Allow always',
              _meta: { 'agy.security.warning': { message: 'Broad access' } }
            },
            ...baseRequest.options
          ]
        },
        context
      )
    ).toEqual(PROMPTED)

    // Switching the session into plan mode stops auto-approval until it leaves plan mode.
    options.adoptConfigOptions(modeConfig('plan'))
    expect(await onPermission(baseRequest, context)).toEqual(PROMPTED)

    // Own mode backed by host always-proceed (launchArgsGrantFullAccess) auto-approves on shared server except in plan mode.
    const ownOptions = new AcpStructuredOptions(spec.dialect)
    ownOptions.adoptConfigOptions(modeConfig('default'))
    const ownChild = {
      lane: {},
      spec,
      options: ownOptions,
      ...acpLaunchPermission(spec, true, 'own'),
      turns: { acceptsRequests: true }
    }
    const onOwn = acpStructuredPermissionHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
      () => ownChild as never,
      spec,
      prompts
    )
    expect(await onOwn(baseRequest, context)).toEqual(AUTO)
    ownOptions.adoptConfigOptions(modeConfig('plan'))
    expect(await onOwn(baseRequest, context)).toEqual(PROMPTED)
    // Unconfirmed/omitted mode config must also fall through to prompts.
    ownOptions.adoptConfigOptions([])
    expect(await onOwn(baseRequest, context)).toEqual(PROMPTED)

    // Approve for me (auto) lets agy review requests; anything agy still asks must reach the user.
    const autoOptions = new AcpStructuredOptions(spec.dialect)
    autoOptions.adoptConfigOptions(modeConfig('auto'))
    const autoChild = {
      lane: {},
      spec,
      options: autoOptions,
      ...acpLaunchPermission(spec, false, 'auto'),
      turns: { acceptsRequests: true }
    }
    const onAuto = acpStructuredPermissionHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
      () => autoChild as never,
      spec,
      prompts
    )
    expect(await onAuto(baseRequest, context)).toEqual(PROMPTED)
  }

  // An agent reporting its full-access mode cannot escalate an Ask chat into auto-approval.
  const hermesOptions = new AcpStructuredOptions(HERMES_LAUNCH_SPEC.dialect)
  hermesOptions.adoptConfigOptions(modeConfig('session'))
  const askHermes = {
    lane: {},
    spec: HERMES_LAUNCH_SPEC,
    options: hermesOptions,
    ...acpLaunchPermission(HERMES_LAUNCH_SPEC, false, 'ask'),
    turns: { acceptsRequests: true }
  }
  const onHermes = acpStructuredPermissionHandler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
    () => askHermes as never,
    HERMES_LAUNCH_SPEC,
    prompts
  )
  expect(await onHermes(baseRequest, context)).toEqual(PROMPTED)
})

afterEach(() => setAgentFullAccessPolicy(() => false))

it('asks in a running full-access chat as soon as the team blocks full access', async () => {
  const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
  options.adoptConfigOptions(modeConfig('default'))
  const child = {
    lane: {},
    spec: ANTIGRAVITY_LAUNCH_SPEC,
    options,
    ...acpLaunchPermission(ANTIGRAVITY_LAUNCH_SPEC, true, 'full-access'),
    turns: { acceptsRequests: true }
  }
  const onPermission = acpStructuredPermissionHandler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
    () => child as never,
    ANTIGRAVITY_LAUNCH_SPEC,
    prompts
  )
  expect(await onPermission(baseRequest, context)).toEqual(AUTO)
  setAgentFullAccessPolicy(() => true)
  expect(await onPermission(baseRequest, context)).toEqual(PROMPTED)
})

it("launches without full access while the team blocks it, even from the agent's own settings", async () => {
  const launch = async (permissionMode: 'own' | 'full-access') =>
    (
      await resolveAcpLaunchUserOverrides(
        {
          spec: { ...HERMES_LAUNCH_SPEC, ownPermissionGrantsFullAccess: async () => true },
          env: {},
          kept: undefined
        },
        { permissionMode, readOnly: null, toolFree: false, record: {} }
      )
    ).fullAccess
  expect(await Promise.all([launch('own'), launch('full-access')])).toEqual([true, true])
  setAgentFullAccessPolicy(() => true)
  expect(await Promise.all([launch('own'), launch('full-access')])).toEqual([false, false])
})
