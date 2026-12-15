import { getAgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/agent-session-option-catalog'
import type { CatalogModel } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { createNativeChatPtySessionOptions } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-pty-session-options'
import type { NativeChatTurnHeldOptionSurface } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-turn-held-option-surface'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import { holdMobileOptionPicksDuringTurns } from './use-mobile-turn-held-option-picks'
import type { MobileNativeChatSessionOptionsHookArgs } from './use-mobile-native-chat-session-options'

export type SurfaceEntry = {
  agent: string
  canSwitchOmpModel: boolean
  surface: NativeChatTurnHeldOptionSurface
  /** The discovered list last handed to the surface. */
  models: readonly CatalogModel[] | null
  /** Set once the tab runs another agent: its late writes must not overwrite the new agent's cache. */
  retired: boolean
}

export function createMobileSurfaceEntry(args: {
  agent: string
  scopeKey: string
  identity: string
  canSwitchOmpModel: boolean
  latest: { readonly current: MobileNativeChatSessionOptionsHookArgs }
  activeIdentity: { readonly current: string | null }
  t: Translate
}): SurfaceEntry | null {
  const { agent, identity, latest, activeIdentity } = args
  const midSession = getAgentSessionOptionCatalog(agent)?.modelApply.midSession
  // Phone-only: desktop confirms a Claude model switch on its terminal screen; the phone cannot, so it never saves one as a launch default.
  const modelSwitchUnconfirmable =
    midSession?.kind === 'command' && midSession.detectAgentInteraction !== undefined
  const ptySurface = createNativeChatPtySessionOptions({
    agent,
    scopeKey: args.scopeKey,
    mode: 'live',
    modelLabel: mobileNativeChatSessionOptionSay(args.t)('model'),
    canSwitchOmpModel: args.canSwitchOmpModel,
    dispatchCommand: async (command, options) => {
      // One controller serves every tab: a queued pick must not reach the tab opened since.
      if (activeIdentity.current !== identity) {
        throw new Error('The chat changed before the command was sent.')
      }
      // A pick held through the turn waits for a queued send instead of failing on the terminal lock.
      const outcome = await latest.current.dispatchCommand(command, {
        ...(options?.delivery ? { delivery: options.delivery } : {}),
        afterQueuedSends: entry.surface.sendingHeldPick() !== null
      })
      if (entry.retired) {
        throw new Error('The tab started another agent.')
      }
      // Desktop commits a pick only after the terminal confirms the write.
      if (outcome === 'rejected' || outcome === 'unknown') {
        throw new Error('The terminal did not accept the command.')
      }
    },
    onAgentPicker: () => {
      if (activeIdentity.current === identity) {
        latest.current.onAgentPicker?.()
      }
    },
    persistSelection: (pick) => {
      // A pick that lands after the phone moved to another host's chat must not become that host's default.
      if (
        activeIdentity.current !== identity ||
        (modelSwitchUnconfirmable && pick.optionId === 'model')
      ) {
        return
      }
      latest.current.writeSettings?.({
        type: 'apply-picks',
        agent,
        picks: [modelSwitchUnconfirmable ? { ...pick, adoptModelAsLaunchDefault: false } : pick]
      })
    }
  })
  if (!ptySurface) {
    return null
  }
  const entry: SurfaceEntry = {
    agent,
    canSwitchOmpModel: args.canSwitchOmpModel,
    models: null,
    retired: false,
    surface: holdMobileOptionPicksDuringTurns(ptySurface, identity, args.t, (message) => {
      if (activeIdentity.current === identity) {
        latest.current.onOptionError?.(message)
      }
    })
  }
  return entry
}
