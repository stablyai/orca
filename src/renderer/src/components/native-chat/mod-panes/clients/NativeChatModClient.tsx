import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionModClientEvent } from '../../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type { ModPaneNode } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { length } from '../mod-pane-tree-style'
import type { ModPaneAct } from '../NativeChatModPaneFields'
import { ModPaneUnrevealedContext, NativeChatModPaneTree } from '../NativeChatModPaneTree'
import { modClientKey, modClientPointer } from './mod-client-input'
import { MOD_CLIENT_FRAME } from './mod-client-frame'
import { ModClientHostContext, type ModClientHost } from './mod-client-host-context'
import { loadModClientModule, type ModClientModule } from './mod-client-modules'
import { useModClient } from './use-mod-client'
import { useModClientView } from './use-mod-client-view'

type ClientNode = Extract<ModPaneNode, { kind: 'client' }>

// Each one is a frame and a thread.
const MAX_RUNNING = 8
let running = 0

const CONTROLS = 'button, input, textarea, a, [role="combobox"]'

/** A mod's mini-app (`Client`): its code runs apart, and Orca draws the tree it answers with. */
export function NativeChatModClient({ node }: { node: ClientNode }): React.JSX.Element {
  const host = useContext(ModClientHostContext)
  const hash = host?.hashes[node.plugin]
  return host === null || hash === undefined ? (
    <ModClientNote reason={null} />
  ) : (
    // New code starts the mini-app over; a redraw only hands it new props.
    <ModClientSlot
      key={`${node.plugin}:${hash}:${node.module}`}
      node={node}
      host={host}
      hash={hash}
    />
  )
}

function ModClientNote({ reason }: { reason: string | null }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      title={reason ?? undefined}
      className="w-fit max-w-full truncate rounded-md border border-dashed border-border px-1.5 text-2xs text-chat-foreground-faint"
    >
      {t('components.native-chat.modPanes.clientFailed', 'This mini-app could not run')}
    </span>
  )
}

type SlotProps = { node: ClientNode; host: ModClientHost; hash: string }

/** Starts a mini-app when it is first seen, so one waiting for hover takes no other's place. */
function ModClientSlot(props: SlotProps): React.JSX.Element | null {
  const unrevealed = useContext(ModPaneUnrevealedContext)
  const [seen, setSeen] = useState(!unrevealed)
  if (!unrevealed && !seen) {
    setSeen(true)
  }
  return seen ? <ModClientAdmission {...props} /> : null
}

function ModClientAdmission(props: SlotProps): React.JSX.Element | null {
  const [admitted, setAdmitted] = useState<boolean | null>(null)
  useEffect(() => {
    const admits = running < MAX_RUNNING
    setAdmitted(admits)
    if (!admits) {
      return
    }
    running += 1
    return () => {
      running -= 1
    }
  }, [])
  if (admitted === null) {
    return null
  }
  return admitted ? <ModClientRegion {...props} /> : <ModClientNote reason={null} />
}

function ModClientRegion({ node, host, hash }: SlotProps): React.JSX.Element {
  const { plugin, module: path, key: client } = node
  const { component, instanceId, act } = host
  const region = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState<{ module: ModClientModule | null } | null>(null)
  useEffect(() => {
    let current = true
    void loadModClientModule(act, { plugin, hash, path }).then(
      (module) => current && setLoaded({ module })
    )
    return () => {
      current = false
    }
  }, [act, hash, path, plugin])
  const address = useMemo(
    () => ({ plugin, client, module: path, component, instanceId }),
    [client, component, instanceId, path, plugin]
  )
  // Props a message's answer gave stand until the mod draws others.
  const [answered, setAnswered] = useState<{ over: unknown; props: unknown } | null>(null)
  const drawnProps = useStableJson(node.props)
  const props = answered !== null && answered.over === drawnProps ? answered.props : drawnProps
  const running = useModClient({
    frame,
    module: loaded?.module ?? null,
    plugin,
    props,
    view: useModClientView(region),
    onPost: (data) => {
      void act({ action: 'client-message', ...address, data }).then((result) => {
        if (result.status === 'ok' && result.props) {
          setAnswered({ over: drawnProps, props: result.props })
        }
      })
    }
  })
  const { send } = running
  const actInside = useCallback<ModPaneAct>(
    (operation) => {
      const event: AgentSessionModClientEvent | null =
        operation.action === 'press'
          ? { type: 'press' }
          : operation.action === 'input'
            ? { type: 'input', kind: operation.kind, value: operation.value }
            : operation.action === 'select'
              ? { type: 'select', value: operation.value }
              : null
      if (event !== null && 'handle' in operation) {
        const { type: _type, ...payload } = event
        // Its plugin is told first. Not awaited: a redraw meanwhile would drop the press's handle.
        const told =
          operation.key === undefined
            ? null
            : act({ action: 'client-press', ...address, element: operation.key, event })
        send('held', { handle: operation.handle, event: payload })
        if (told) {
          return told
        }
      }
      return Promise.resolve({ status: 'ok' })
    },
    [act, address, send]
  )
  const move = useRef<{ frame: number; event: Record<string, unknown> } | null>(null)
  useEffect(() => () => cancelAnimationFrame(move.current?.frame ?? 0), [])
  const sendMove = (): void => {
    const latest = move.current
    move.current = null
    if (latest) {
      cancelAnimationFrame(latest.frame)
      send('pointer', latest.event)
    }
  }
  const onPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!running.pointer) {
      return
    }
    const pointer = modClientPointer(event)
    if (event.type === 'pointermove') {
      if (move.current) {
        move.current.event = pointer
      } else {
        move.current = { event: pointer, frame: requestAnimationFrame(sendMove) }
      }
      return
    }
    if (event.type === 'pointerdown') {
      // A press on a control of its own is that control's.
      if (event.target instanceof Element && event.target.closest(CONTROLS)) {
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    sendMove()
    send('pointer', pointer)
  }
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!running.key || event.target !== event.currentTarget) {
      return
    }
    if (event.key === 'Escape') {
      event.stopPropagation()
      event.currentTarget.blur()
      return
    }
    const key = modClientKey(event)
    if (key !== null) {
      event.preventDefault()
      event.stopPropagation()
      send('key', key)
    }
  }
  const failed = running.fault !== null || (loaded !== null && loaded.module === null)
  return (
    <div
      ref={region}
      data-native-chat-mod-client=""
      role={running.key ? 'application' : undefined}
      aria-label={running.key ? client : undefined}
      tabIndex={running.key ? 0 : undefined}
      className={cn(
        'relative flex max-w-full min-w-0 flex-col overflow-clip rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        node.width === null && 'w-full',
        running.pointer && 'touch-none select-none'
      )}
      style={{
        width: length(node.width, '--mod-pane-cell-width'),
        height: length(node.height, '--mod-pane-cell-height'),
        flexGrow: node.grow ?? undefined
      }}
      onPointerDown={onPointer}
      onPointerMove={onPointer}
      onPointerUp={onPointer}
      onPointerEnter={onPointer}
      onPointerLeave={onPointer}
      onKeyDown={onKeyDown}
    >
      {failed ? (
        <ModClientNote reason={running.fault} />
      ) : (
        <iframe
          ref={frame}
          // Never allow-same-origin: the mod's code must not reach Orca.
          sandbox="allow-scripts"
          srcDoc={MOD_CLIENT_FRAME}
          title={client}
          aria-hidden
          tabIndex={-1}
          className="hidden"
        />
      )}
      {running.tree ? (
        <NativeChatModPaneTree tree={running.tree} paneId={instanceId} act={actInside} />
      ) : null}
    </div>
  )
}

/** The same object while its contents are the same, so a redraw alone sends nothing. */
function useStableJson(value: unknown): unknown {
  const text = JSON.stringify(value ?? {})
  return useMemo<unknown>(() => JSON.parse(text), [text])
}
