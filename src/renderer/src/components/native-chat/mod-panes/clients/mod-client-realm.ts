import { isRecord } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-props'
import { MOD_CLIENT_FRAME } from './mod-client-frame'
import type { ModClientHost } from './mod-client-host-context'
import type { ModClientModule } from './mod-client-modules'

type Act = ModClientHost['act']
type Message = Record<string, unknown>
type Realm = {
  open: (heard: (message: Message) => void) => ModClient
  end: () => void
  users: number
}

/** One mini-app, as its drawing talks to it. */
export type ModClient = { tell: (message: Message) => void; close: () => void }

// Each one is a frame and a thread.
const MAX_REALMS = 8
// A redraw can swap every mini-app of a mod at once.
const LINGER_MS = 1000

const realms = new Set<Realm>()
const byChat = new WeakMap<Act, Map<string, Realm>>()
let nextId = 0

function startRealm(module: ModClientModule, onEnd: () => void): Realm {
  const frame = document.createElement('iframe')
  // Never allow-same-origin: the mod's code must not reach Orca.
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.hidden = true
  frame.srcdoc = MOD_CLIENT_FRAME
  const clients = new Map<string, (message: Message) => void>()
  let early: Message[] | null = [
    { type: 'load', files: module.files, runtime: module.runtime, limits: module.limits }
  ]
  let lingering: ReturnType<typeof setTimeout> | undefined
  const tell = (message: Message): void => {
    if (early) {
      early.push(message)
      return
    }
    // '*': the frame's origin is opaque, so no other target can name it.
    frame.contentWindow?.postMessage(message, '*')
  }
  const onMessage = ({ data, source }: MessageEvent<unknown>): void => {
    if (source === null || source !== frame.contentWindow || !isRecord(data)) {
      return
    }
    if (data.type === 'ready') {
      const held = early ?? []
      early = null
      held.forEach(tell)
    } else if (data.type === 'ended') {
      const told = [...clients.values()]
      realm.end()
      told.forEach((heard) => heard({ type: 'fault', reason: data.reason }))
    } else if (typeof data.id === 'string') {
      clients.get(data.id)?.(data)
    }
  }
  const realm: Realm = {
    users: 0,
    open: (heard) => {
      const id = `client-${++nextId}`
      clearTimeout(lingering)
      clients.set(id, heard)
      realm.users = clients.size
      return {
        tell: (message) => tell({ ...message, id }),
        close: () => {
          if (!clients.delete(id)) {
            return
          }
          realm.users = clients.size
          tell({ type: 'end', id })
          if (clients.size === 0) {
            lingering = setTimeout(realm.end, LINGER_MS)
          }
        }
      }
    },
    end: () => {
      clearTimeout(lingering)
      clients.clear()
      window.removeEventListener('message', onMessage)
      frame.remove()
      realms.delete(realm)
      onEnd()
    }
  }
  window.addEventListener('message', onMessage)
  document.body.append(frame)
  realms.add(realm)
  return realm
}

/** Runs a mini-app beside its mod's others in this chat, which share its modules' state as they do
 *  in Claude Code; null when too many mods run already. */
export function openModClient(
  {
    act,
    plugin,
    hash,
    module
  }: { act: Act; plugin: string; hash: string; module: ModClientModule },
  heard: (message: Message) => void
): ModClient | null {
  const ofChat = byChat.get(act) ?? new Map<string, Realm>()
  byChat.set(act, ofChat)
  const key = `${plugin}\u0000${hash}`
  const known = ofChat.get(key)
  if (known) {
    return known.open(heard)
  }
  if (realms.size >= MAX_REALMS) {
    ;[...realms].find((realm) => realm.users === 0)?.end()
  }
  if (realms.size >= MAX_REALMS) {
    return null
  }
  const realm = startRealm(module, () => ofChat.delete(key))
  ofChat.set(key, realm)
  return realm.open(heard)
}
