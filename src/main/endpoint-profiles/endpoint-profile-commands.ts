/** Shared by IPC and RPC so paired clients change profiles on the host that holds the keys; Electron-free. */
import { randomUUID } from 'node:crypto'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import {
  EndpointProfileAddParams,
  EndpointProfileIdParams,
  EndpointProfileUpdateParams
} from '../../shared/rpc-contract/accounts/endpoint-profile-params'
import {
  isEndpointApiKeyShape,
  normalizeEndpointBaseUrl
} from '../../shared/endpoint-profiles/endpoint-profile-url'
import type {
  EndpointProfile,
  EndpointProfilesState,
  EndpointProfileTestResult
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import { testEndpointProfileConnection } from './endpoint-profile-connection-test'
import {
  changeEndpointProfiles,
  endpointProfilesEnvelopeFile,
  endpointProfilesProtection,
  readEndpointProfiles,
  summarizeEndpointProfile
} from './endpoint-profile-store'

export async function getEndpointProfilesState(): Promise<EndpointProfilesState> {
  const unreadable = await savedCredentialUnreadable(endpointProfilesEnvelopeFile())
  if (unreadable !== undefined) {
    return { profiles: [], protection: null, unreadable }
  }
  let profiles: EndpointProfile[]
  try {
    profiles = await readEndpointProfiles()
  } catch {
    return { profiles: [], protection: null, unreadable: 'unreadable' }
  }
  return {
    profiles: profiles.map(summarizeEndpointProfile),
    protection: await endpointProfilesProtection()
  }
}

/** Reject a change when this host cannot open the existing seal; it would overwrite someone else's profiles. */
export async function assertEndpointProfilesOpenHere(): Promise<void> {
  if ((await savedCredentialUnreadable(endpointProfilesEnvelopeFile())) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('Endpoint profiles')
  }
}

export async function addEndpointProfile(input: unknown): Promise<EndpointProfilesState> {
  const params = EndpointProfileAddParams.parse(input)
  if (!isEndpointApiKeyShape(params.apiKey)) {
    throw new Error('The API key cannot contain spaces or line breaks')
  }
  const profile: EndpointProfile = {
    id: randomUUID(),
    label: params.label,
    protocol: params.protocol,
    baseUrl: normalizeEndpointBaseUrl(params.baseUrl),
    apiKey: params.apiKey,
    ...(params.presetId ? { presetId: params.presetId } : {}),
    agents: [...new Set(params.agents)]
  }
  await assertEndpointProfilesOpenHere()
  await changeEndpointProfiles((profiles) => [...profiles, profile])
  return getEndpointProfilesState()
}

export async function updateEndpointProfile(input: unknown): Promise<EndpointProfilesState> {
  const params = EndpointProfileUpdateParams.parse(input)
  await assertEndpointProfilesOpenHere()
  await changeEndpointProfiles((profiles) =>
    profiles.map((profile) =>
      profile.id === params.id
        ? {
            ...profile,
            label: params.label ?? profile.label,
            agents: params.agents ? [...new Set(params.agents)] : profile.agents
          }
        : profile
    )
  )
  return getEndpointProfilesState()
}

export async function removeEndpointProfile(input: unknown): Promise<EndpointProfilesState> {
  const { id } = EndpointProfileIdParams.parse(input)
  await changeEndpointProfiles((profiles) => profiles.filter((profile) => profile.id !== id))
  return getEndpointProfilesState()
}

/** Remembers the model list a successful test returns, so later features can offer it without a request. */
export async function testEndpointProfile(input: unknown): Promise<EndpointProfileTestResult> {
  const { id } = EndpointProfileIdParams.parse(input)
  const profile = (await readEndpointProfiles()).find((candidate) => candidate.id === id)
  if (!profile) {
    return { ok: false, error: 'That profile no longer exists' }
  }
  const result = await testEndpointProfileConnection(profile)
  if (result.ok) {
    await assertEndpointProfilesOpenHere()
    await changeEndpointProfiles((profiles) =>
      profiles.map((candidate) =>
        candidate.id === id ? { ...candidate, models: result.models } : candidate
      )
    )
  }
  return result
}
