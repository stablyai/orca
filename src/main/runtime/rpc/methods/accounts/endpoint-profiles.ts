import { defineMethod } from '../../core'
import {
  EndpointProfileAddParams,
  EndpointProfileIdParams,
  EndpointProfileUpdateParams
} from '../../../../../shared/rpc-contract/accounts/endpoint-profile-params'
import {
  addEndpointProfile,
  getEndpointProfilesState,
  removeEndpointProfile,
  testEndpointProfile,
  updateEndpointProfile
} from '../../../../endpoint-profiles/endpoint-profile-commands'

// Profiles and their keys live on this host; replies carry a key hint, never the key.
export const ENDPOINT_PROFILE_METHODS = [
  defineMethod({
    name: 'accounts.endpointProfilesState',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => getEndpointProfilesState()
  }),
  defineMethod({
    name: 'accounts.endpointProfileAdd',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: EndpointProfileAddParams,
    handler: async (params) => addEndpointProfile(params)
  }),
  defineMethod({
    name: 'accounts.endpointProfileUpdate',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: EndpointProfileUpdateParams,
    handler: async (params) => updateEndpointProfile(params)
  }),
  defineMethod({
    name: 'accounts.endpointProfileRemove',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: EndpointProfileIdParams,
    handler: async (params) => removeEndpointProfile(params)
  }),
  defineMethod({
    name: 'accounts.endpointProfileTest',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: EndpointProfileIdParams,
    handler: async (params) => testEndpointProfile(params)
  })
] as const
