import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert } from 'react-native'
import { useNavigation } from 'expo-router'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import {
  BRIDGE_CHAT_FORK_VERB,
  chatForkParamsSchema,
  type BridgeChatForkParams,
  type BridgeChatForkResult
} from '../bridge/native-capabilities/bridge-chat-fork-verb'
import { chatForkCopy } from '../../session/chat-fork/chat-fork-copy'
import {
  runChatFork,
  type ChatForkRunDeps,
  type ChatForkRunTarget
} from '../../session/chat-fork/chat-fork-run'
import { MobileChatForkSheet } from '../../session/chat-fork/MobileChatForkSheet'
import {
  askMobileWorktreeForkBase,
  readMobileWorktreeForkSource,
  type MobileWorktreeForkBase
} from '../../session/mobile-structured-chat-worktree-fork'
import { useNativeDeviceVerbs, type NativeDeviceVerb } from '../../platform/use-native-device-verbs'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { pageRouteWorkspace } from '../page-storage/page-storage-keys'
import { translate } from '../../i18n/mobile-i18n'
import { hostDocumentSession } from '../../notifications/delivery-policy/notification-viewing-policy'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

type Pending = {
  params: BridgeChatForkParams
  settle: (result: BridgeChatForkResult) => void
  visible: boolean
}

const MAX_NOTICES = 8
const SHEET_CLOSE_FALLBACK_MS = 1_000
const MAX_NOTICE_CHARS = 1024

// Only the page can fork beside its chat or into a new worktree there; this sheet runs other hosts.
const pageOnly = (): Promise<never> =>
  Promise.reject(new Error('a fork on the page’s own host runs in the page'))

/** The served page's Fork sheet, drawn by the app over it with every paired host. */
export function useShellChatForkSheet(
  hostId: string,
  sessionId: string | null,
  routePathname: string
): {
  serve: (params: unknown) => Promise<BridgeChatForkResult>
  sheet: React.JSX.Element | null
} {
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const open = useRef<Pending | null>(null)
  const running = useRef(false)
  // Set while a confirmed relay runs and the page that asked has gone: the shell reports its end.
  const relay = useRef<{ pageLeft: boolean } | null>(null)
  const sheetClosed = useRef<(() => void) | null>(null)
  const ctx = useRpcClientContext()
  const { client } = useHostClient(hostId)
  const openMobileSession = useOpenMobileSession()
  const navigation = useNavigation()
  const finish = useCallback((result: BridgeChatForkResult) => {
    const current = open.current
    open.current = null
    current?.settle(result)
    setPending((shown) => (shown ? { ...shown, visible: false } : null))
  }, [])
  // A new page document, or leaving the screen, cancels what the old one asked for; a confirmed
  // relay can't be stopped, so it runs on and reports its own end.
  useEffect(
    () => () => {
      if (relay.current) {
        relay.current.pageLeft = true
      } else {
        finish({ outcome: 'cancelled' })
      }
    },
    [finish, sessionId]
  )
  // The shell relays only from the workspace it shows: its route's, or the session its host
  // document reported opening inside itself.
  const showsWorkspace = useCallback(
    (worktreeId: string): boolean => {
      const routed = pageRouteWorkspace(routePathname)
      const shown =
        routed === null
          ? routePathname === `/h/${encodeURIComponent(hostId)}`
            ? hostDocumentSession(hostId)
            : undefined
          : routed.hostId === hostId
            ? routed
            : undefined
      return shown !== undefined && 'worktreeId' in shown && shown.worktreeId === worktreeId
    },
    [hostId, routePathname]
  )
  const serve = useCallback(
    (params: unknown): Promise<BridgeChatForkResult> => {
      const read = chatForkParamsSchema.parse(params)
      if (open.current || running.current) {
        return Promise.reject(new Error('a Fork sheet is already open'))
      }
      if (!showsWorkspace(read.worktreeId)) {
        return Promise.reject(new Error('a fork must come from the workspace on screen'))
      }
      return new Promise((settle) => {
        const entry: Pending = { params: read, settle, visible: true }
        open.current = entry
        setPending(entry)
      })
    },
    [showsWorkspace]
  )
  const acquireHost = useCallback<ChatForkRunDeps['acquireHost']>(
    (targetHostId) => {
      const acquisition = {}
      const held = ctx.acquire(targetHostId, acquisition)
      return { client: held, release: () => ctx.release(targetHostId, acquisition) }
    },
    [ctx]
  )
  const confirm = useCallback(
    (target: ChatForkRunTarget) => {
      const params = open.current?.params
      if (!params || running.current) {
        return
      }
      // The page may have opened another workspace while the sheet was up.
      if (!showsWorkspace(params.worktreeId)) {
        finish({ outcome: 'done', notices: [chatForkCopy.notOnScreen()] })
        return
      }
      if (target.hostId === hostId && target.workspace.kind === 'new') {
        // react-native-web's Alert is a no-op, so the app asks the branch prompt the page would show.
        running.current = true
        // iOS drops an Alert raised while the sheet's Modal is still closing.
        const closed = new Promise<void>((resolve) => {
          sheetClosed.current = resolve
          setTimeout(resolve, SHEET_CLOSE_FALLBACK_MS)
        })
        setPending((shown) => (shown ? { ...shown, visible: false } : null))
        // A request the page already settled (it left) asks nothing more.
        const asked = open.current
        const live = (): boolean => open.current === asked
        // The host document can show another session while this waits, without a new page document.
        const stillShown = (): boolean => live() && showsWorkspace(params.worktreeId)
        void closed
          .then(() =>
            stillShown() ? askShellWorktreeForkBase(client, params.worktreeId, stillShown) : null
          )
          .then((base) => {
            if (live() && !showsWorkspace(params.worktreeId)) {
              finish({ outcome: 'done', notices: [chatForkCopy.notOnScreen()] })
              return
            }
            finish(
              base
                ? { outcome: 'here', target: wireTarget({ ...target, base }) }
                : { outcome: 'cancelled' }
            )
          })
          .finally(() => {
            running.current = false
          })
        return
      }
      if (target.hostId === hostId) {
        finish({ outcome: 'here', target: wireTarget(target) })
        return
      }
      running.current = true
      const ran = { pageLeft: false }
      relay.current = ran
      // The push lands after this run settles, so focus alone still names this page then.
      let opened = false
      setBusy(true)
      void runOnOtherHost(params, target, {
        client,
        hostId,
        acquireHost,
        openSession: (targetHostId, worktreeId, name) => {
          opened = true
          openMobileSession({ hostId: targetHostId, worktreeId, name })
        },
        onProgress: setProgress
      }).then((notices) => {
        running.current = false
        relay.current = null
        setBusy(false)
        setProgress(null)
        // The page that would say how it went is gone or covered by the opened fork, and a toast
        // needs a visible screen; a native alert does not. A success shows as the opened fork.
        const alerted =
          (ran.pageLeft || opened || !navigation.isFocused()) && notices[0] !== undefined
        if (alerted) {
          Alert.alert(translate('chat.fork.sheet.title', 'Fork chat'), notices[0])
        }
        finish({ outcome: 'done', notices: alerted ? [] : notices })
      })
    },
    [acquireHost, client, finish, hostId, navigation, openMobileSession, showsWorkspace]
  )
  if (!pending) {
    return { serve, sheet: null }
  }
  const { params } = pending
  return {
    serve,
    sheet: (
      <MobileChatForkSheet
        key={`${params.forkFrom.sessionId}:${params.forkFrom.throughItemId}`}
        visible={pending.visible}
        preset={params.preset}
        source={{
          hostId,
          worktreeId: params.worktreeId,
          client,
          capabilities: params.capabilities,
          agent: params.agent,
          surface: params.surface,
          usageLimited: params.usageLimited,
          canCopy: params.canCopy,
          canExport: params.canExport,
          canNewWorktree: params.canNewWorktree,
          canSubagent: params.canSubagent
        }}
        busy={busy}
        progress={progress}
        onConfirm={confirm}
        onClose={() => {
          if (!running.current) {
            finish({ outcome: 'cancelled' })
          }
        }}
        onAfterClose={() => {
          sheetClosed.current?.()
          sheetClosed.current = null
          setPending((shown) => (shown?.visible ? shown : null))
        }}
      />
    )
  }
}

/** Forks onto another paired host from here, holding both connections; returns what to tell the page. */
async function runOnOtherHost(
  params: BridgeChatForkParams,
  target: ChatForkRunTarget,
  deps: Pick<ChatForkRunDeps, 'acquireHost' | 'openSession' | 'onProgress'> & {
    client: RpcClient | null
    hostId: string
  }
): Promise<string[]> {
  const notices: string[] = []
  const say = (message: string): void => {
    if (notices.length < MAX_NOTICES) {
      notices.push(message.slice(0, MAX_NOTICE_CHARS))
    }
  }
  try {
    await runChatFork(
      {
        client: deps.client,
        hostId: deps.hostId,
        worktreeId: params.worktreeId,
        agent: params.agent,
        terminal: params.surface === 'terminal',
        recap: (scope) => params.recaps[scope]
      },
      {
        createFork: pageOnly,
        createWorktreeFork: pageOnly,
        acquireHost: deps.acquireHost,
        openSession: deps.openSession,
        onProgress: deps.onProgress,
        showToast: say
      },
      target,
      params.forkFrom
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message.trim() : ''
    say(chatForkCopy.failed(TUI_AGENT_DISPLAY_NAMES[target.agent], detail))
  }
  return notices.filter((notice) => notice.length > 0)
}

function wireTarget(
  target: ChatForkRunTarget
): Extract<BridgeChatForkResult, { outcome: 'here' }>['target'] {
  const { hostCapabilities, ...rest } = target
  return hostCapabilities ? { ...rest, hostCapabilities: [...hostCapabilities] } : rest
}

async function askShellWorktreeForkBase(
  client: RpcClient | null,
  sourceWorktreeId: string,
  live: () => boolean
): Promise<MobileWorktreeForkBase | null> {
  const source = client ? await readMobileWorktreeForkSource(client, sourceWorktreeId) : undefined
  // The page may have left during the read; its request asks nothing more.
  return live() ? askMobileWorktreeForkBase(source?.branch?.trim() || null) : null
}

/** A shell page's device verbs, with the app's Fork sheet serving its own. */
export function useShellDeviceVerbs(
  hostId: string,
  sessionId: string | null,
  reportsSkippedMedia: boolean,
  routePathname: string
) {
  const chatFork = useShellChatForkSheet(hostId, sessionId, routePathname)
  const serveDevice = useNativeDeviceVerbs(sessionId, hostId, reportsSkippedMedia)
  const serve = (verb: NativeDeviceVerb | typeof BRIDGE_CHAT_FORK_VERB, params: unknown) =>
    verb === BRIDGE_CHAT_FORK_VERB ? chatFork.serve(params) : serveDevice(verb, params)
  return { serve, sheet: chatFork.sheet }
}
