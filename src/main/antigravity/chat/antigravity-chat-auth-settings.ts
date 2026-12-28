import {
  resolveAntigravityChatAuthConfig,
  AntigravityChatAuthConfigSchema,
  type AntigravityChatAuthConfig
} from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { ANTIGRAVITY_LAUNCH_GATE, antigravityChatSignIn } from './antigravity-chat-account'
import { notifyAntigravityChatAuthChanged } from './antigravity-chat-route'
import { envHasGeminiApiKey } from './antigravity-chat-credential'
import {
  assertAntigravityChatAuthPublished,
  publishAntigravityChatAuth
} from './antigravity-chat-auth-publication'

type AuthStore = Pick<RuntimeStore, 'getSettings' | 'updateSettingsAndFlush' | 'updateSettings'>

export function readAntigravityChatAuthConfig(store: AuthStore): AntigravityChatAuthConfig | null {
  const value = store.getSettings().antigravityChatAuth
  assertAntigravityChatAuthPublished(value)
  if (value === undefined) {
    return { method: 'oauth-personal' }
  }
  const parsed = AntigravityChatAuthConfigSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function applyAntigravityChatAuthConfig(
  store: AuthStore,
  value: unknown,
  releaseIdleChats: () => Promise<void>,
  mobileSwitch?: { validate: () => Promise<void>; usingEnvironmentKey: boolean }
): Promise<AntigravityChatAuthConfig> {
  const next = { ...resolveAntigravityChatAuthConfig(value) }
  const read = ANTIGRAVITY_LAUNCH_GATE.enter(undefined)
  let unchanged: boolean
  try {
    // A malformed saved choice must still be repairable from Account settings.
    const value = store.getSettings().antigravityChatAuth
    assertAntigravityChatAuthPublished(value)
    const previous = AntigravityChatAuthConfigSchema.safeParse(
      value === undefined ? { method: 'oauth-personal' } : value
    )
    unchanged = previous.success && JSON.stringify(previous.data) === JSON.stringify(next)
  } finally {
    read.leave()
  }
  if (unchanged) {
    return Promise.resolve(next)
  }
  if (!store.updateSettingsAndFlush || !store.updateSettings) {
    throw new Error(
      'Antigravity account settings cannot be saved on this host. Update Orca and try again.'
    )
  }
  const flush = store.updateSettingsAndFlush.bind(store)
  const restore = store.updateSettings.bind(store)
  const needsConfiguredKey =
    mobileSwitch?.usingEnvironmentKey &&
    envHasGeminiApiKey(store.getSettings().agentDefaultEnv?.antigravity ?? {})
  return ANTIGRAVITY_LAUNCH_GATE.run(
    mobileSwitch?.validate ?? releaseIdleChats,
    () => {
      const previous = store.getSettings().antigravityChatAuth
      return publishAntigravityChatAuth(next, async () => {
        let keyRemoved = false
        try {
          await flush(
            { antigravityChatAuth: next },
            {
              notifyListeners: true,
              // Desktop settings can change while this write waits behind another profile save.
              shouldUpdate: needsConfiguredKey
                ? (current) => {
                    keyRemoved = !envHasGeminiApiKey(current.agentDefaultEnv?.antigravity ?? {})
                    return !keyRemoved
                  }
                : undefined
            }
          )
        } catch (error) {
          if (store.getSettings().antigravityChatAuth === next) {
            restore({ antigravityChatAuth: previous })
          }
          throw error
        }
        if (keyRemoved) {
          throw new Error('Antigravity sign-in changed. Try again.')
        }
        // Only retire sessions after a successful phone switch. Cleanup cannot undo a saved choice.
        if (mobileSwitch) {
          try {
            await releaseIdleChats()
          } catch (error) {
            console.warn(
              '[antigravity] could not release idle chats after changing sign-in:',
              error
            )
          }
        }
        // Clear stale catalog failures before publishing so subscribers re-read the new method cleanly.
        agentModelCatalogStore.expireAgent('antigravity')
        agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
        // agy's login and any sign-in under way are agy's, not the method's; surfaces just re-read.
        antigravityChatSignIn.set({ ...antigravityChatSignIn.get().value })
        notifyAntigravityChatAuthChanged()
        return next
      })
    },
    { stopRetained: false, refuseIfStarting: Boolean(mobileSwitch) }
  )
}
