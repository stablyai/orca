/** Shared by IPC and RPC so paired clients change profiles on the host that holds the keys; Electron-free. */
import { randomUUID } from 'node:crypto'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import {
  EndpointProfileAddParams,
  EndpointProfileIdParams,
  EndpointProfileSelectParams,
  EndpointProfileUpdateParams
} from '../../shared/rpc-contract/accounts/endpoint-profile-params'
import {
  isEndpointApiKeyShape,
  normalizeEndpointBaseUrl
} from '../../shared/endpoint-profiles/endpoint-profile-url'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  ENDPOINT_PROFILE_AGENTS,
  endpointProfileSupportsAgent
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import type {
  EndpointProfile,
  EndpointProfileActiveIds,
  EndpointProfilesState,
  EndpointProfileTestResult
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import { clearQwenEndpointProfileHome } from './endpoint-profile-qwen-home'
import { testEndpointProfileConnection } from './endpoint-profile-connection-test'
import {
  changeEndpointProfiles,
  endpointProfilesEnvelopeFile,
  endpointProfilesProtection,
  readEndpointProfiles,
  summarizeEndpointProfile
} from './endpoint-profile-store'

/** Where the per-agent selection lives; the same settings store every host surface reads. */
export type EndpointProfileSelectionStore = {
  getSettings(): { activeEndpointProfileIds?: EndpointProfileActiveIds }
  updateSettings?: (updates: Partial<GlobalSettings>) => unknown
}

function selectionStillValid(
  profiles: readonly EndpointProfile[],
  active: EndpointProfileActiveIds | undefined
): EndpointProfileActiveIds {
  const kept: EndpointProfileActiveIds = {}
  for (const agent of ENDPOINT_PROFILE_AGENTS) {
    const id = active?.[agent]
    if (
      id &&
      profiles.some((profile) => profile.id === id && endpointProfileSupportsAgent(profile, agent))
    ) {
      kept[agent] = id
    }
  }
  return kept
}

/** Drops selections whose profile is gone or no longer allows the agent. */
function pruneSelection(
  store: EndpointProfileSelectionStore | undefined,
  profiles: readonly EndpointProfile[]
): void {
  const current = store?.getSettings().activeEndpointProfileIds
  if (!store?.updateSettings || !current) {
    return
  }
  const kept = selectionStillValid(profiles, current)
  if (JSON.stringify(kept) !== JSON.stringify(current)) {
    store.updateSettings({ activeEndpointProfileIds: kept })
  }
}

/** Takes the key off disk once Qwen Code no longer uses the profile it was written for. */
async function releaseQwenHome(
  store: EndpointProfileSelectionStore | undefined,
  usedBefore: string | undefined
): Promise<void> {
  if (usedBefore && usedBefore !== store?.getSettings().activeEndpointProfileIds?.['qwen-code']) {
    await clearQwenEndpointProfileHome(usedBefore, { profileGone: false })
  }
}

export async function getEndpointProfilesState(
  store?: EndpointProfileSelectionStore
): Promise<EndpointProfilesState> {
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
    ...(store
      ? { active: selectionStillValid(profiles, store.getSettings().activeEndpointProfileIds) }
      : {}),
    protection: await endpointProfilesProtection()
  }
}

/** Reject a change when this host cannot open the existing seal; it would overwrite someone else's profiles. */
export async function assertEndpointProfilesOpenHere(): Promise<void> {
  if ((await savedCredentialUnreadable(endpointProfilesEnvelopeFile())) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('Endpoint profiles')
  }
}

/** An agent speaks one wire protocol; a profile cannot list an agent its protocol does not serve. */
function assertAgentsMatchProtocol(
  protocol: EndpointProfile['protocol'],
  agents: readonly EndpointProfile['agents'][number][]
): void {
  for (const agent of agents) {
    if (!endpointProfileSupportsAgent({ agents: [agent], protocol }, agent)) {
      throw new Error(`A ${protocol} profile cannot be used with ${agent}`)
    }
  }
}

export async function addEndpointProfile(
  input: unknown,
  store?: EndpointProfileSelectionStore
): Promise<EndpointProfilesState> {
  const params = EndpointProfileAddParams.parse(input)
  if (!isEndpointApiKeyShape(params.apiKey)) {
    throw new Error('The API key cannot contain spaces or line breaks')
  }
  assertAgentsMatchProtocol(params.protocol, params.agents)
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
  return getEndpointProfilesState(store)
}

export async function updateEndpointProfile(
  input: unknown,
  store?: EndpointProfileSelectionStore
): Promise<EndpointProfilesState> {
  const params = EndpointProfileUpdateParams.parse(input)
  await assertEndpointProfilesOpenHere()
  const profiles = await changeEndpointProfiles((existing) =>
    existing.map((profile) => {
      if (profile.id !== params.id) {
        return profile
      }
      const { defaultModel: previousModel, ...rest } = profile
      if (params.agents) {
        assertAgentsMatchProtocol(profile.protocol, params.agents)
      }
      const defaultModel = params.defaultModel === undefined ? previousModel : params.defaultModel
      if (defaultModel && !profile.models?.includes(defaultModel)) {
        throw new Error('Choose a model from the list the profile returned when tested')
      }
      return {
        ...rest,
        label: params.label ?? profile.label,
        agents: params.agents ? [...new Set(params.agents)] : profile.agents,
        allowAutomations: params.allowAutomations ?? profile.allowAutomations,
        ...(defaultModel ? { defaultModel } : {})
      }
    })
  )
  const usedBefore = store?.getSettings().activeEndpointProfileIds?.['qwen-code']
  pruneSelection(store, profiles)
  await releaseQwenHome(store, usedBefore)
  return getEndpointProfilesState(store)
}

export async function removeEndpointProfile(
  input: unknown,
  store?: EndpointProfileSelectionStore
): Promise<EndpointProfilesState> {
  const { id } = EndpointProfileIdParams.parse(input)
  const profiles = await changeEndpointProfiles((existing) =>
    existing.filter((profile) => profile.id !== id)
  )
  pruneSelection(store, profiles)
  await clearQwenEndpointProfileHome(id, { profileGone: true })
  return getEndpointProfilesState(store)
}

/** `id: null` returns the agent to its own configuration. */
export async function selectEndpointProfile(
  input: unknown,
  store: EndpointProfileSelectionStore
): Promise<EndpointProfilesState> {
  const { agent, id } = EndpointProfileSelectParams.parse(input)
  if (!store.updateSettings) {
    throw new Error('Settings cannot be changed on this host')
  }
  if (id !== null) {
    const profile = (await readEndpointProfiles()).find((candidate) => candidate.id === id)
    if (!profile) {
      throw new Error('That profile no longer exists')
    }
    if (!endpointProfileSupportsAgent(profile, agent)) {
      throw new Error('That profile is not allowed for this agent')
    }
  }
  const { [agent]: previous, ...others } = store.getSettings().activeEndpointProfileIds ?? {}
  store.updateSettings({
    activeEndpointProfileIds: id === null ? others : { ...others, [agent]: id }
  })
  if (agent === 'qwen-code') {
    await releaseQwenHome(store, previous)
  }
  return getEndpointProfilesState(store)
}

function withRefreshedModels(profile: EndpointProfile, models: string[]): EndpointProfile {
  const { defaultModel, ...rest } = profile
  return {
    ...rest,
    models,
    ...(defaultModel && models.includes(defaultModel) ? { defaultModel } : {})
  }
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
        candidate.id === id ? withRefreshedModels(candidate, result.models) : candidate
      )
    )
  }
  return result
}
