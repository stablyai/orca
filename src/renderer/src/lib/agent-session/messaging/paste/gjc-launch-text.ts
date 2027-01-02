import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { captureRemotePtyOwner } from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { withDeadline } from './agent-paste-draft-wait'

const SEAM_PANE_PTY_FIELDS = ['ptyIdsByTabId'] as const

/** The host owns GJC's readiness and writes. A missing/old host is a refusal, not a raw paste. */
export async function sendGjcLaunchText(args: {
  ptyId: string
  tabId: string
  content: string
  submit: boolean
  beforeSend?: () => boolean | Promise<boolean>
}): Promise<boolean> {
  const { ptyId, tabId, content, submit } = args
  const owner = captureRemotePtyOwner(ptyId)
  if (isRemoteRuntimePtyId(ptyId) && !owner) {
    return false
  }
  const samePane = (): boolean =>
    owner?.isCurrent() !== false &&
    useAppStore.getState().ptyIdsByTabId[tabId]?.includes(ptyId) === true
  const abort = new AbortController()
  const unwatch = subscribeAppStoreKeys(SEAM_PANE_PTY_FIELDS, () => {
    if (!samePane()) {
      abort.abort()
    }
  })
  try {
    if ((await args.beforeSend?.()) === false || !samePane()) {
      return false
    }
    const result = await callRuntimeRpc(
      owner?.target ?? { kind: 'local' },
      'terminal.deliverLaunchText',
      { ...(owner ? { terminal: owner.terminal } : { ptyId }), text: content, submit },
      { signal: abort.signal, abortableLocal: true, timeoutMs: 75_000 }
    )
    return result.delivered
  } catch (error) {
    if (!abort.signal.aborted) {
      console.warn('[agent-launch] GJC launch text host request failed', error)
    }
    return false
  } finally {
    unwatch()
  }
}

/** Wait only for a PTY binding; unlike the legacy scanner this confers no readiness. */
export function waitForGjcLaunchPty(
  tabId: string,
  timeoutMs: number,
  expected?: string
): Promise<string | null> {
  // Spawn can resolve before the transport publishes its PTY into the tab. Wait for that exact
  // binding rather than refusing early or authorizing a different pane in the same tab.
  const read = (): string | undefined => {
    const ids = useAppStore.getState().ptyIdsByTabId[tabId]
    return expected ? ids?.find((id) => id === expected) : ids?.[0]
  }
  const found = read()
  if (found) {
    return Promise.resolve(found)
  }
  const ready = Promise.withResolvers<string>()
  const unsubscribe = subscribeAppStoreKeys(SEAM_PANE_PTY_FIELDS, () => {
    const ptyId = read()
    if (ptyId) {
      ready.resolve(ptyId)
    }
  })
  return withDeadline(ready.promise, timeoutMs).finally(unsubscribe)
}
