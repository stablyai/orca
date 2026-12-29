import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type React from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  createNativeChatRestartStore,
  type NativeChatRestartStore
} from '../../native-chat-recovery/offers/native-chat-restart-runtime-store'
import type {
  ResumeCandidate,
  ResumeFailure
} from '../../native-chat-recovery/tree/native-chat-resume-on-restart-grouping'
import { attentionHostRevision, resumeHostHasItems, summarizeResumeHost } from './attention-summary'
import { StatusBarAttentionPillPresenter, attentionHandlers } from './StatusBarAttentionPill'
import type { AttentionHost } from './use-status-bar-attention'

// Production-shaped: real restart stores, occurrences, summaries and pill handlers. Only the RPC
// transport is stubbed. Two invented computers share the local seam; their ids never overlap
// ("l…" for this computer, "b…" for build-box), which is how the stub tells them apart.
type HostKey = 'local' | 'build'
type Held = { method: string; host: HostKey; ids: string[]; reply: () => void }

const chat = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})
const failure = (sessionId: string): ResumeFailure => ({
  ...chat(sessionId),
  failedAt: 1,
  outcome: 'refused',
  reason: 'agent_session_restart_request_failed',
  retryable: true
})

function createHostStub() {
  const offers: Record<HostKey, { sessions: ResumeCandidate[]; failed: ResumeFailure[] }> = {
    local: { sessions: ['l0', 'l1', 'l2'].map(chat), failed: [] },
    build: { sessions: ['b0', 'b1'].map(chat), failed: [failure('bf0')] }
  }
  const log: string[] = []
  const held: Held[] = []
  let reading: HostKey = 'local'
  const hostOf = (ids: readonly string[]): HostKey => (ids[0]?.startsWith('b') ? 'build' : 'local')
  const answer = (host: HostKey) => ({ ok: true, result: { ...offers[host] } })
  const hold = (method: string, host: HostKey, ids: string[], settle: () => unknown) =>
    new Promise((resolve) => {
      held.push({ method, host, ids, reply: () => resolve(settle()) })
    })
  const drop = (host: HostKey, ids: readonly string[]) => {
    const gone = new Set(ids)
    offers[host] = {
      sessions: offers[host].sessions.filter((row) => !gone.has(row.sessionId)),
      failed: offers[host].failed.filter((row) => !gone.has(row.sessionId))
    }
  }
  const sessionIdsOf = (params: unknown): string[] => {
    const value =
      params && typeof params === 'object' && 'sessionIds' in params ? params.sessionIds : []
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
  }
  async function call(request: { method: string; params?: unknown }) {
    const ids = sessionIdsOf(request.params)
    switch (request.method) {
      case 'agentSession.restartResumable':
        log.push(`read ${reading}`)
        return answer(reading)
      case 'agentSession.restartResumableDismiss': {
        const host = hostOf(ids)
        log.push(`dismiss ${host} [${ids.join(',')}] held`)
        return hold(request.method, host, ids, () => {
          drop(host, ids)
          log.push(`dismiss ${host} settled`)
          return { ...answer(host), result: { ...offers[host], dismissed: ids } }
        })
      }
      case 'agentSession.restartContinue': {
        const host = hostOf(ids)
        log.push(`continue ${host} [${ids.join(',')}] held`)
        return hold(request.method, host, ids, () => {
          drop(host, ids)
          log.push(`continue ${host} settled`)
          return {
            ok: true,
            result: {
              ...offers[host],
              continued: ids.map((sessionId) => ({ sessionId, outcome: 'continued' })),
              skipped: []
            }
          }
        })
      }
      default:
        return null
    }
  }
  return {
    log,
    call,
    setReading: (host: HostKey) => {
      reading = host
    },
    /** Replies to the oldest held request for that method and computer. */
    release: (method: 'dismiss' | 'continue', host: HostKey): boolean => {
      const index = held.findIndex(
        (entry) =>
          entry.method.endsWith(method === 'dismiss' ? 'Dismiss' : 'Continue') &&
          entry.host === host
      )
      if (index === -1) {
        return false
      }
      held.splice(index, 1)[0]!.reply()
      return true
    }
  }
}

let stub: ReturnType<typeof createHostStub> | null = null
let stores: Record<HostKey, NativeChatRestartStore> | null = null
let restore: (() => void) | null = null

function install(): void {
  restore?.()
  stub = createHostStub()
  const active = stub
  const runtime = window.api.runtime
  const passthrough = runtime.call.bind(runtime)
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof runtime.call>[0]) =>
      (await active.call(request)) ?? passthrough(request)
  })
  stores = {
    local: createNativeChatRestartStore({ kind: 'local' }),
    build: createNativeChatRestartStore({ kind: 'local' })
  }
  const live = stores
  Reflect.set(window, '__occurrence', {
    log: active.log,
    release: active.release,
    // A dismissal from the resume toast that holds this computer's turn with no running row.
    dismiss: (host: HostKey, ids: string[]) => void live[host].dismissNativeChatRestartOffer(ids)
  })
  // The fixture page is reused, so the next fixture gets the real runtime and no stray stores.
  restore = () => {
    Reflect.set(window.api, 'runtime', runtime)
    live.local.dispose()
    live.build.dispose()
    Reflect.deleteProperty(window, '__occurrence')
    restore = null
  }
}

function useStoreSnapshot(store: NativeChatRestartStore) {
  const offer = useSyncExternalStore(store.subscribe, store.getNativeChatRestartOffer)
  const run = useSyncExternalStore(store.subscribe, store.getNativeChatRestartRun)
  return { offer, run }
}

function RealOccurrences(): React.JSX.Element | null {
  const live = stores!
  const local = useStoreSnapshot(live.local)
  const build = useStoreSnapshot(live.build)
  useEffect(() => {
    void (async () => {
      stub!.setReading('local')
      await live.local.readNativeChatRestartOffer()
      stub!.setReading('build')
      await live.build.readNativeChatRestartOffer()
    })()
    return () => restore?.()
  }, [live])
  const hosts = useMemo((): AttentionHost[] => {
    const entries = [
      { key: 'local', name: null, store: live.local, ...local },
      { key: 'env-build', name: 'build-box', store: live.build, ...build }
    ]
    return entries
      .map(({ key, name, store, offer, run }) => {
        const summary = summarizeResumeHost(offer, run)
        return {
          key,
          name,
          store,
          summary,
          revision: attentionHostRevision(offer.listedAt, summary)
        }
      })
      .filter((host) => resumeHostHasItems(host.summary))
  }, [live, local, build])
  return (
    <div className="flex h-[30rem] flex-col justify-end bg-background">
      <div
        data-orca-status-bar=""
        className="relative flex h-6 min-h-[24px] items-center gap-4 overflow-clip bg-background px-3.5 text-xs whitespace-nowrap"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 text-muted-foreground">
          <span>Used</span>
          <span className="tabular-nums text-foreground">34%</span>
        </div>
        <StatusBarAttentionPillPresenter
          input={{ hosts, notices: [], cliGroups: [], cliFact: null }}
          handlers={attentionHandlers(hosts, [])}
        />
      </div>
    </div>
  )
}

export const realOccurrences = defineFixture({
  width: 600,
  setup: install,
  render: () => <RealOccurrences />
})
