import {
  HostListParams,
  HostRemoveParams,
  HostRepoLinkListParams,
  HostRepoLinkParams,
  HostSetParams,
  ProjectLimitListParams,
  ProjectLimitSetParams,
  RunsOnChoicesParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-host-registry-params'
import type { RunsOnChoice } from '../../../../../shared/automations/automation-runs-on'
import type { HostListResult } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

export const ORCHESTRATION_HOST_REGISTRY_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.runsOnChoices',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RunsOnChoicesParams,
    handler: async (
      _params,
      { runtime }
    ): Promise<{ fleetOn: boolean; choices: RunsOnChoice[] }> => {
      const { isWorkerFleetOn } =
        await import('../../../orchestration/federation/worker-fleet-switch')
      if (!isWorkerFleetOn(runtime)) {
        return { fleetOn: false, choices: [] }
      }
      const { listRegisteredHosts } = await import('../../../orchestration/hosts/host-registry')
      const { runsOnChoices } = await import('../../../../../shared/automations/automation-runs-on')
      return {
        fleetOn: true,
        choices: runsOnChoices(await listRegisteredHosts(runtime, { refresh: 'never' }))
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.hostList',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: HostListParams,
    handler: async (params, { runtime }): Promise<HostListResult> => {
      const { listRegisteredHosts } = await import('../../../orchestration/hosts/host-registry')
      const { withHostFits } = await import('../../../orchestration/hosts/host-fit-inputs')
      const { hostRoom } =
        await import('../../../../../shared/orchestration/hosts/host-resource-fit')
      const hosts = await listRegisteredHosts(runtime, {
        refresh: params.refresh ? 'always' : 'never'
      })
      const fitted = withHostFits(runtime.getOrchestrationDb(), hosts, {})
      return {
        hosts: fitted.map(({ logins: _logins, fit, ...host }) => ({
          ...host,
          ...(fit ? { room: hostRoom(fit) } : {})
        }))
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.hostSet',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: HostSetParams,
    handler: async (params, ctx) => {
      const { updateHostSettings } =
        await import('../../../orchestration/hosts/host-settings-update')
      return updateHostSettings(ctx.runtime, params, ctx)
    }
  }),
  // Retires a fleet host that is gone: a person's act (app, phone or CLI), never an agent's or a peer's.
  defineOrchestrationMethod({
    name: 'orchestration.hostRemove',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: HostRemoveParams,
    handler: async (params, ctx) => {
      const { removeFleetHost } = await import('../../../orchestration/hosts/fleet-host-removal')
      return removeFleetHost(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.hostRepoLink',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: HostRepoLinkParams,
    handler: async (params, ctx) => {
      const { setHostRepoLink } = await import('../../../orchestration/hosts/host-repo-links')
      return setHostRepoLink(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.hostRepoLinks',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: HostRepoLinkListParams,
    handler: async (params, { runtime }) => {
      const { listRepoLinks } = await import('../../../orchestration/hosts/host-repo-links')
      return listRepoLinks(runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.projectLimitSet',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ProjectLimitSetParams,
    handler: async (params, ctx) => {
      const { setProjectLimit } = await import('../../../orchestration/hosts/project-limit-admin')
      return setProjectLimit(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.projectLimitList',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectLimitListParams,
    handler: async (_params, { runtime }) => {
      const { listProjectLimitStatus } =
        await import('../../../orchestration/hosts/project-limit-admin')
      return listProjectLimitStatus(runtime)
    }
  })
]
