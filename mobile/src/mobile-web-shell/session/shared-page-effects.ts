import type { ActiveGeneration } from '../generations/generation-store'
import {
  refuseSharedAppPage,
  sharedAppPageFor,
  sharedPageAtFault
} from '../app-page/shared-app-page'
import { shellDownloadedAssets } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import { cachedGenerationOf } from './cached-generation-of'
import type { ShellEffectContext } from './mobile-web-shell-session-effects'
import type {
  CachedGeneration,
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellSessionState
} from './mobile-web-shell-session-contract'

type Screen = { readonly hostId: string; readonly session: () => MobileWebShellSession }

export type SharedPageEffects = {
  /** Runs `effect` against the shared page; false leaves it to the computer's own. */
  readonly run: (
    effect: MobileWebShellSessionEffect,
    context: Pick<ShellEffectContext, 'flow' | 'send'>
  ) => Promise<boolean>
  /** Whether the shared page just failed here, so opening again uses the computer's own. */
  readonly gaveUp: (state: MobileWebShellSessionState) => boolean
}

function heldGenerationOf(page: ActiveGeneration): CachedGeneration {
  const generation = cachedGenerationOf(page)
  return { ...generation, compat: { ...generation.compat, heldByApp: true } }
}

/** Answers a screen's own questions about its page from the shared one: nothing is asked of the computer. */
export function createSharedPageEffects({ hostId, session }: Screen): SharedPageEffects {
  let using: ActiveGeneration | null = null
  const refuse = (page: ActiveGeneration): void => {
    refuseSharedAppPage(hostId, page.buildId)
    using = null
  }
  return {
    run: async (effect, { flow, send }) => {
      if (effect.kind === 'open-cache') {
        using = await sharedAppPageFor(hostId, () => {
          const { gates, routePathname: pathname, wide } = session()
          return { gates, screen: { pathname, wide } }
        })
        if (using !== null) {
          send({ type: 'cache-read', flow, generation: heldGenerationOf(using) })
        }
        return using !== null
      }
      const page = using
      if (page === null) {
        return false
      }
      if (effect.kind === 'delete-cache') {
        // Its files draw Home and every other computer's screens, so they stay.
        refuse(page)
        return true
      }
      if (effect.kind === 'read-manifest') {
        const { buildId, totalBytes, routes, compat } = heldGenerationOf(page)
        const totalAssets = shellDownloadedAssets(page.manifest).length
        send({
          type: 'manifest-read',
          flow,
          manifest: { ...compat, buildId, totalBytes, totalAssets, routes }
        })
        return true
      }
      return false
    },
    gaveUp: (state) => {
      const atFault =
        state.kind === 'failed'
          ? sharedPageAtFault(state.reason)
          : // It lists the screen and cannot open it with these params; the computer's own page may.
            state.kind === 'wall' && state.verdict.reason === 'page-route-unlisted'
      if (using === null || !atFault) {
        return false
      }
      refuse(using)
      return true
    }
  }
}
