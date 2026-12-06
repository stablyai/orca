import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  EndpointProfilesState,
  EndpointProfileSummary
} from '../../../../../../shared/endpoint-profiles/endpoint-profile-types'
import { LOCAL_USAGE_CREDENTIAL_HOST } from '../usage/usage-credential-host'
import { EndpointProfilesSection } from './EndpointProfilesSection'

const PROFILES: EndpointProfileSummary[] = [
  {
    id: 'p1',
    label: 'QwenCloud Token Plan (OpenAI-compatible)',
    protocol: 'openai',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
    keyHint: 'sk-…a1b2',
    models: ['qwen3-coder-plus', 'qwen3-max', 'qwen3-coder-flash'],
    presetId: 'qwencloud-token-plan-intl-openai',
    agents: ['qwen-code'],
    defaultModel: 'qwen3-coder-plus'
  },
  {
    id: 'p2',
    label: 'QwenCloud Token Plan (Anthropic-compatible)',
    protocol: 'anthropic',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic',
    keyHint: 'sk-…a1b2',
    models: ['qwen3-max', 'qwen3-coder-plus'],
    presetId: 'qwencloud-token-plan-intl-anthropic',
    agents: ['claude'],
    defaultModel: 'qwen3-max'
  },
  {
    id: 'p3',
    label: 'Local gateway',
    protocol: 'openai',
    baseUrl: 'http://localhost:4000/v1',
    keyHint: null,
    agents: ['qwen-code'],
    allowAutomations: true
  }
]

function seed(state: EndpointProfilesState): () => void {
  return () => {
    window.api.endpointProfiles = {
      getState: () => Promise.resolve(state),
      add: () => Promise.resolve(state),
      update: () => Promise.resolve(state),
      remove: () => Promise.resolve(state),
      select: () => Promise.resolve(state),
      test: () => Promise.resolve({ ok: true, models: ['qwen3-coder-plus'] })
    }
  }
}

export const list = defineFixture({
  width: 720,
  setup: seed({
    profiles: PROFILES,
    active: { claude: 'p2', 'qwen-code': 'p1' },
    protection: 'sealed'
  }),
  render: () => (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <EndpointProfilesSection host={LOCAL_USAGE_CREDENTIAL_HOST} />
    </div>
  )
})

export const empty = defineFixture({
  ...list,
  setup: seed({ profiles: [], active: {}, protection: null })
})

export const adding = defineFixture({
  ...list,
  interact: (frame) => {
    const addButton = [...frame.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Add profile')
    )
    addButton?.click()
  }
})

export const narrow = defineFixture({ ...list, width: 360 })
