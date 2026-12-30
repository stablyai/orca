import { ChatMoveStepReply } from '#shared/rpc-contract/chat-move/chat-move-start'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useTranslate } from '@/i18n/use-translate'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  clearChatMoveRun,
  readChatMoveRun,
  runChatMove,
  subscribeChatMoveRuns
} from '@/runtime/native-chat/chat-move-runs'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { retainNativeChatHostOutage } from '@/runtime/native-chat/status/native-chat-host-outage-latch'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useRuntimeHostConfirmedConnected } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { useSessionFeed } from '../session/status/structured-agent-session-status-hooks'
import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { followMovedChat } from './follow-moved-chat'

/** The environment an installation is paired as; '' for this computer, null while it is neither. */
function environmentOfInstallation(
  state: Pick<
    AppState,
    'ownLineageInstallationId' | 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'
  >,
  installationId: string | undefined
): string | null {
  if (installationId === state.ownLineageInstallationId) {
    return ''
  }
  const paired = state.runtimeEnvironments.find(({ id, installationId: saved }) => {
    const status = lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(id))
    return (status?.hostDescriptor?.installationId ?? saved) === installationId
  })
  return paired?.id ?? null
}

async function readComputerName(target: RuntimeClientTarget): Promise<string> {
  const saved =
    target.kind === 'local'
      ? (await window.api.runtime.getStatus()).machineName
      : selectExecutionHostDisplayLabel(
          useAppStore.getState(),
          executionHostIdForStructuredTarget(target)
        )
  return saved?.trim() || 'Orca'
}

async function copyChat(target: RuntimeClientTarget, sessionId: string, targetSessionId: string) {
  const params = { action: 'copy', sessionId, targetSessionId }
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  const stream = await subscribeRuntimeRpc(target, 'chatMove.step', params, {
    onEvent: (frame) => (frame === 'checking' ? undefined : resolve(frame)),
    onClose: reject,
    onError: reject
  })
  const reply = ChatMoveStepReply.parse(await promise.finally(() => stream.unsubscribe()))
  return 'copyId' in reply ? reply.copyId : undefined
}

/** For a chat that went to another computer: takes the person there, or says why it can't. */
export function useNativeChatMovedPlace({
  sessionId,
  tabId,
  target,
  isVisible
}: Pick<NativeChatStructuredViewProps, 'sessionId' | 'tabId' | 'target' | 'isVisible'>): {
  notices: NativeChatComposerNotice[]
  sendBlockedReason: string
} | null {
  const t = useTranslate()
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const read = () => feed.getNamingSnapshot().get(sessionId)?.movedTo
  const movedTo = useSyncExternalStore(subscribe, read, read)
  const environmentId = useAppStoreFieldsWhen(
    movedTo !== undefined,
    ['ownLineageInstallationId', 'runtimeEnvironments', 'runtimeStatusByEnvironmentId'],
    (state) => environmentOfInstallation(state, movedTo?.installationId),
    null
  )
  const connected = useRuntimeHostConfirmedConnected(environmentId || null)
  const there = useMemo(
    (): RuntimeClientTarget | null =>
      environmentId ? { kind: 'environment', environmentId } : null,
    [environmentId]
  )
  // Said only once a lost connection lasts, as in any chat on that computer.
  const outage = useNativeChatHostOutage(there)
  useEffect(
    () => (environmentId ? retainNativeChatHostOutage(environmentId) : undefined),
    [environmentId]
  )
  const run = useSyncExternalStore(subscribeChatMoveRuns, () => readChatMoveRun(sessionId))
  // One pane can show another chat later, so what was tried counts only for its own place.
  const place = movedTo ? `${sessionId}:${movedTo.sessionId}` : ''
  const openingCopy = useRef(false)
  const [copying, setCopying] = useState(false)
  const [followed, setFollowed] = useState<{ place: string; failed: boolean }>()
  const followedHere = followed?.place === place ? followed : undefined
  const reachable = environmentId === '' || connected
  const unreachable = environmentId === null || outage !== null

  const ask = useCallback(
    async (action: 'resolve' | 'retry' | 'keep') => {
      if (movedTo) {
        await runChatMove({
          action,
          sessionId,
          from: target.kind === 'environment' ? target.environmentId : null,
          to: environmentId || null,
          sourceLabel: await readComputerName(target),
          targetLabel: movedTo.label
        })
      }
    },
    [environmentId, movedTo, sessionId, target]
  )

  const state = movedTo?.state
  const shown = isVisible && state !== undefined
  useEffect(() => {
    if (!shown) {
      return
    }
    // Opening it again asks again.
    return () => {
      clearChatMoveRun(sessionId)
      setFollowed(undefined)
    }
  }, [sessionId, shown])
  useEffect(() => {
    if (!copying && shown && state === 'locked' && !run && reachable) {
      void ask('resolve')
    }
  }, [ask, copying, reachable, run, shown, state])

  const continuesAs = state === 'moved' ? movedTo?.sessionId : undefined
  const follow = Boolean(!copying && continuesAs && shown && reachable && !followedHere)
  useEffect(() => {
    if (!follow || !continuesAs) {
      return
    }
    setFollowed({ place, failed: false })
    void followMovedChat(
      { sessionId, tabId },
      { sessionId: continuesAs, target: there ?? { kind: 'local' } }
    )
      .catch(() => false)
      .then((opened) => {
        if (!opened) {
          setFollowed((latest) => (latest?.place === place ? { place, failed: true } : latest))
        }
      })
  }, [continuesAs, follow, place, sessionId, tabId, there])

  const asking = run && !run.result ? run.params.action : undefined
  // Busy: another window runs the move, and its end shows in the chat's own state.
  const moving = asking === 'start' || asking === 'retry' || run?.result?.reason === 'busy'
  if (!movedTo && !moving) {
    return null
  }
  const computer = movedTo?.label ?? run?.params.targetLabel
  const say = (notice: Pick<NativeChatComposerNotice, 'text' | 'action'>, unsure = false) => ({
    sendBlockedReason: notice.text,
    notices: [
      unsure
        ? { ...notice, key: 'chat-move', kind: 'host' as const, tone: 'muted' as const }
        : { ...notice, key: 'chat-move', kind: 'move' as const }
    ]
  })
  if (state === 'moved') {
    const line = say({
      text: t('components.native-chat.move.continuesOn', 'Continues on {{computer}}', { computer }),
      action: environmentId
        ? {
            label: t('components.native-chat.move.connect', 'Connect'),
            onClick: () =>
              void connectRuntimeHostAndReloadProjects(environmentId).then(() =>
                setFollowed(undefined)
              )
          }
        : undefined
    })
    return unreachable || followedHere?.failed ? line : { ...line, notices: [] }
  }
  const tryAgain = {
    label: t('components.native-chat.move.tryAgain', 'Try again'),
    onClick: () => void ask('retry')
  }
  const keeping = asking === 'keep'
  if (keeping || run?.result?.reason === 'absent') {
    const keep = t('components.native-chat.move.keepHere', 'Keep it here')
    return say(
      {
        text: t('components.native-chat.move.notThere', 'The chat isn’t on {{computer}}.', {
          computer
        }),
        action: {
          ...tryAgain,
          disabled: keeping,
          status: (
            <NativeChatActionButton
              label={keep}
              disabled={keeping}
              onClick={() => void ask('keep')}
            />
          )
        }
      },
      true
    )
  }
  const unsure = run?.result?.state === 'locked' || run?.result?.state === 'failed'
  if (!moving && (unreachable || unsure)) {
    const copy = async () => {
      if (!movedTo || openingCopy.current) {
        return
      }
      openingCopy.current = true
      setCopying(true)
      try {
        const id = await copyChat(target, sessionId, movedTo.sessionId)
        if (!id || !(await followMovedChat({ sessionId }, { sessionId: id, target }))) {
          showChatOpenUnavailable()
        }
      } catch {
        showChatOpenUnavailable()
      }
      openingCopy.current = false
      setCopying(false)
    }
    return say(
      {
        text: t(
          'components.native-chat.move.cannotReach',
          'Can’t reach {{computer}}. The chat may already be there.',
          { computer }
        ),
        action: {
          ...tryAgain,
          disabled: copying,
          onClick: () => void ask('resolve'),
          status: state === 'locked' && (
            <NativeChatActionButton
              label={t('components.native-chat.move.continueInCopy', 'Continue in a copy')}
              disabled={copying || Boolean(asking)}
              onClick={() => void copy()}
            />
          )
        }
      },
      true
    )
  }
  return say({
    text: t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', { computer })
  })
}
