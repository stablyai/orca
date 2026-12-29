import { defineMethod } from '../../core'
import {
  EndpointProfileAddParams,
  EndpointProfileIdParams,
  EndpointProfileSelectParams,
  EndpointProfileUpdateParams
} from '../../../../../shared/rpc-contract/accounts/endpoint-profile-params'
import {
  addEndpointProfile,
  getEndpointProfilesState,
  removeEndpointProfile,
  selectEndpointProfile,
  testEndpointProfile,
  updateEndpointProfile
} from '../../../../endpoint-profiles/endpoint-profile-commands'

// Profiles and their keys live on this host; replies carry a key hint, never the key.
export const ENDPOINT_PROFILE_METHODS = [
  defineMethod({
    name: 'accounts.endpointProfilesState',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, { runtime }) => getEndpointProfilesState(runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'accounts.endpointProfileAdd',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: EndpointProfileAddParams,
    handler: async (params, { runtime }) =>
      addEndpointProfile(params, runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'accounts.endpointProfileUpdate',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: EndpointProfileUpdateParams,
    handler: async (params, { runtime }) =>
      updateEndpointProfile(params, runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'accounts.endpointProfileRemove',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: EndpointProfileIdParams,
    handler: async (params, { runtime }) =>
      removeEndpointProfile(params, runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'accounts.endpointProfileSelect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: EndpointProfileSelectParams,
    handler: async (params, { runtime }) =>
      selectEndpointProfile(params, runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'accounts.endpointProfileTest',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: EndpointProfileIdParams,
    handler: async (params) => testEndpointProfile(params)
  })
] as const
