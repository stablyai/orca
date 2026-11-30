import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createRevisionedHostStateStore } from '../../hosts/observations/revisioned-host-state-store'
import { subscribeAntigravityLoginChanges } from './runtime-antigravity-accounts-client'

const hostKey = (owner: RuntimeClientTarget): string =>
  owner.kind === 'local' ? '' : owner.environmentId

const frameLogin = (result: unknown): { revision: number; followId: string | null } | null => {
  if (
    typeof result !== 'object' ||
    result === null ||
    !('loginRevision' in result) ||
    typeof result.loginRevision !== 'number'
  ) {
    return null
  }
  const followId =
    'followId' in result && typeof result.followId === 'string' ? result.followId : null
  return { revision: result.loginRevision, followId }
}

let opened = 0
// Orders every frame this renderer accepts: a stream a connection replays, or a restarted host,
// can send a count no higher than before, which is still news.
let frames = 0

/** Per host, how many times agy's stored login has changed; one stream however many rows follow,
 *  opened again after a lost connection. `login` names the host's follow and its count, so a follow
 *  that starts again, which can't say what changed meanwhile, reads as a change. */
export const agyLoginRevisions = createRevisionedHostStateStore<
  RuntimeClientTarget,
  { revision: number; login: string }
>({
  key: hostKey,
  hostKey,
  forgetUnobserved: true,
  subscribe: (owner, handlers) => {
    const stream = ++opened
    return subscribeAntigravityLoginChanges(owner, {
      ...handlers,
      onEvent: (result, runtimeId) => {
        const frame = frameLogin(result)
        if (frame) {
          handlers.onEvent(
            { revision: ++frames, login: `${frame.followId ?? stream}:${frame.revision}` },
            runtimeId
          )
        }
      }
    })
  }
})
