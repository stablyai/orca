import { isAbsoluteBrowserUrl } from '#shared/browser/client-hosting/browser-expected-url'
import { clientOnboardingUI } from './client-onboarding-ui'
import {
  getCommittedStoreTrustedOrcaHooks,
  mutateStoreTrustedOrcaHooks,
  updateStoreUIWithHookTrust
} from './mutate-trusted-orca-hooks'
import type { NativeChatPickerUseTarget } from '#shared/native-chat/input/composer/native-chat-picker-uses'
import type { ChatPickerUses } from '../../persistence/applying-settings/chat-picker-use-recording'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { PersistedTrustedOrcaHooks } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { UiMutateOrcaHookTrustParams } from '../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import type { FeatureInteractionId } from '../../../shared/feature-education/interactions/feature-interaction-catalog'

export type RuntimeClientUiHost = {
  getStore(): RuntimeStore | null
  getWindowId(): number | null
}

/** The saved UI state clients read and change, including which orca.yaml hooks a person trusts. */
export class RuntimeClientUi {
  constructor(private readonly host: RuntimeClientUiHost) {}

  readBrowserHomePage(): string | undefined {
    const url = this.host.getStore()?.parts.preferences?.getBrowserDefaultUrl()
    // A phone can open saved web addresses only. Never turn malformed settings into searches.
    return typeof url === 'string' &&
      isAbsoluteBrowserUrl(url) &&
      /^https?:\/\/[^/\\?#]/i.test(url) &&
      !/[\s\\]/.test(url)
      ? url
      : undefined
  }

  read(): PersistedUIState {
    const store = this.host.getStore()
    if (!store?.getUI) {
      throw new Error('runtime_unavailable')
    }
    return clientOnboardingUI(store.getUI(), this.host.getWindowId())
  }

  update(updates: Partial<PersistedUIState>): PersistedUIState {
    const store = this.host.getStore()
    if (!store?.getUI || !store.updateUI) {
      throw new Error('runtime_unavailable')
    }
    store.updateUI(updates)
    return this.read()
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedUIState {
    const store = this.host.getStore()
    if (!store?.recordFeatureInteraction) {
      throw new Error('runtime_unavailable')
    }
    return clientOnboardingUI(store.recordFeatureInteraction(id), this.host.getWindowId())
  }

  readChatPickerUses(): ChatPickerUses {
    const preferences = this.host.getStore()?.parts.preferences
    if (!preferences?.readChatPickerUses) {
      throw new Error('runtime_unavailable')
    }
    return preferences.readChatPickerUses()
  }

  recordChatPickerUse(target: NativeChatPickerUseTarget): ChatPickerUses {
    const preferences = this.host.getStore()?.parts.preferences
    if (!preferences?.recordChatPickerUse) {
      throw new Error('runtime_unavailable')
    }
    return preferences.recordChatPickerUse(target)
  }

  clearChatPickerUses(): void {
    const preferences = this.host.getStore()?.parts.preferences
    if (!preferences?.clearChatPickerUses) {
      throw new Error('runtime_unavailable')
    }
    preferences.clearChatPickerUses()
  }

  readCommittedHookTrust(): PersistedTrustedOrcaHooks {
    return getCommittedStoreTrustedOrcaHooks(this.host.getStore())
  }

  async mutateHookTrust(params: UiMutateOrcaHookTrustParams): Promise<PersistedUIState> {
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    await mutateStoreTrustedOrcaHooks(store, params)
    return this.read()
  }

  async updateWithHookTrust(updates: Partial<PersistedUIState>): Promise<PersistedUIState> {
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    await updateStoreUIWithHookTrust(store, updates)
    return this.read()
  }
}
