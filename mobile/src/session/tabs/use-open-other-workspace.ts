import { useContext } from 'react'
import { useNavigation } from 'expo-router'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  HOST_SESSION_ROUTE,
  type HostStackPopAction,
  type HostStackSetParamsAction
} from '../../navigation/host-stack-navigation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { workspaceExecutionHostsMatch } from '../../navigation/route-param-reader'
import { WorkspacePeerContext } from '../../navigation/workspace-peer-route'
import { workspaceRouteHref } from '../../navigation/workspace-execution-host'
import {
  hostStackOf,
  showsSession,
  stringParams,
  type StackNavigation
} from '../agent-launch/launched-agent-opener'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { holdSessionLeave } from '../session-leave-guard'
import {
  nextPaneIntent,
  replaceBotRequest,
  SESSION_PANE_INTENT_PARAM
} from '../session-pane-intent'

/** Opens a workspace of this computer from a session, on `paneKey`'s tab when it names one; in this same workspace it only turns to that tab.
 *  False when this session holds the leave. */
export function useOpenOtherWorkspace(
  hostId: string,
  /** Asked before a workspace under this one is gone back to, which closes this one; it calls `leave` when that may go on. */
  beforeLeaving: (leave: () => void) => void = (leave) => leave()
): (workspace: {
  worktreeId: string
  name: string
  paneKey: string | null
  /** The WSL host or server it runs on, when not the computer itself. */
  executionHost?: ExecutionHostId
}) => boolean {
  const router = useRouteHandoff()
  const navigation = useNavigation<
    StackNavigation & { dispatch: (action: HostStackPopAction | HostStackSetParamsAction) => void }
  >()
  const peer = useContext(WorkspacePeerContext)
  return ({ worktreeId, name, paneKey, executionHost }) => {
    // As the link below names it, so an open one is found.
    const expectedPeerFingerprint =
      peer?.hostId === hostId && workspaceExecutionHostsMatch(peer.executionHost, executionHost)
        ? peer.expectedPeerFingerprint
        : undefined
    // A workspace already under this one is gone back to, as the shell does, so it is never mounted twice.
    const host = hostStackOf(navigation)
    const here = host.stack[host.current]
    const hostKey = here && stringParams(here).hostId
    const below =
      hostKey === undefined
        ? -1
        : host.stack.findLastIndex(
            (entry, index) =>
              index <= host.current &&
              entry.name === HOST_SESSION_ROUTE &&
              showsSession(entry, {
                hostId: hostKey,
                worktreeId,
                executionHost,
                expectedPeerFingerprint
              })
          )
    const entry = host.stack[below]
    // Only going back closes this session; any other way keeps it.
    if (holdSessionLeave(entry && below < host.current ? undefined : 'over')) {
      return false
    }
    if (entry?.key && here?.key && host.key) {
      const target = host.key
      const source = here.key
      const entryKey = entry.key
      const goBack = () => {
        const held = stringParams(entry).expectedBotRuntimeId
        if (paneKey || held) {
          navigation.dispatch({
            type: 'SET_PARAMS',
            target,
            source: entryKey,
            payload: {
              params: replaceBotRequest(held, {
                paneKey: paneKey ?? '',
                botItem: '',
                [SESSION_PANE_INTENT_PARAM]: nextPaneIntent()
              })
            }
          })
        }
        if (below < host.current) {
          navigation.dispatch({
            type: 'POP',
            payload: { count: host.current - below },
            target,
            source
          })
        }
      }
      if (below < host.current) {
        beforeLeaving(goBack)
      } else {
        goBack()
      }
      return true
    }
    const pane = paneKey ? `&paneKey=${encodeURIComponent(paneKey)}` : ''
    // Pushed so Back returns here.
    router.push(
      workspaceRouteHref(
        `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}?name=${encodeURIComponent(name)}${pane}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`,
        executionHost
      )
    )
    return true
  }
}
