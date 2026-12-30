import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { requestChatMove } from '@/runtime/native-chat/requests/chat-move'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useRuntimeHostDisconnected } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ChatMoveResult } from '#shared/rpc-contract/chat-move/chat-move-start'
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
  const disconnected = useRuntimeHostDisconnected(environmentId || null)
  // One pane can show another chat later, so an answer counts only for the place it was asked for.
  const place = movedTo ? `${sessionId}:${movedTo.sessionId}:${movedTo.state}` : ''
  const [reached, setReached] = useState<{ place: string; answer?: ChatMoveResult | 'gone' }>()
  const answer = reached?.place === place ? reached.answer : undefined
  const asked = reached?.place === place
  const reachable = environmentId !== null && !disconnected

  const ask = useCallback(
    async (action: 'resolve' | 'retry' | 'keep') => {
      if (!movedTo) {
        return
      }
      const from = target.kind === 'environment' ? target.environmentId : null
      setReached({ place })
      const result = await readComputerName(target)
        .then((sourceLabel) =>
          requestChatMove({
            action,
            sessionId,
            from,
            to: environmentId || null,
            sourceLabel,
            targetLabel: movedTo.label
          })
        )
        .catch((): ChatMoveResult => ({ state: 'failed', reason: 'invalid' }))
      // Busy: an earlier request still runs and brings the answer.
      if (result.reason !== 'busy') {
        setReached((latest) => (latest?.place === place ? { place, answer: result } : latest))
      }
    },
    [environmentId, movedTo, place, sessionId, target]
  )

  useEffect(() => {
    if (!movedTo) {
      return
    }
    if (!isVisible) {
      // Opening it again asks again.
      setReached(undefined)
      return
    }
    if (asked || !reachable) {
      return
    }
    if (movedTo.state === 'locked') {
      void ask('resolve')
      return
    }
    setReached({ place })
    void followMovedChat(
      { sessionId, tabId },
      {
        sessionId: movedTo.sessionId,
        target: environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }
      }
    )
      .catch(() => false)
      .then((opened) => {
        if (!opened) {
          setReached((latest) => (latest?.place === place ? { place, answer: 'gone' } : latest))
        }
      })
  }, [ask, asked, environmentId, isVisible, movedTo, place, reachable, sessionId, tabId])

  if (!movedTo) {
    return null
  }
  const computer = movedTo.label
  const say = (notice: Pick<NativeChatComposerNotice, 'text' | 'action'>, unsure = false) => ({
    sendBlockedReason: notice.text,
    notices: [
      unsure
        ? { ...notice, key: 'chat-move', kind: 'host' as const, tone: 'muted' as const }
        : { ...notice, key: 'chat-move', kind: 'move' as const }
    ]
  })
  if (movedTo.state === 'moved') {
    const line = say({
      text: t('components.native-chat.move.continuesOn', 'Continues on {{computer}}', { computer }),
      action: environmentId
        ? {
            label: t('components.native-chat.move.connect', 'Connect'),
            onClick: () =>
              void connectRuntimeHostAndReloadProjects(environmentId).then(() =>
                setReached(undefined)
              )
          }
        : undefined
    })
    return reachable && answer === undefined ? { ...line, notices: [] } : line
  }
  const tryAgain = {
    label: t('components.native-chat.move.tryAgain', 'Try again'),
    onClick: () => void ask('retry')
  }
  const reason = typeof answer === 'object' ? answer.reason : undefined
  if (reason === 'absent') {
    const keep = t('components.native-chat.move.keepHere', 'Keep it here')
    return say(
      {
        text: t('components.native-chat.move.notThere', 'The chat isn’t on {{computer}}.', {
          computer
        }),
        action: {
          ...tryAgain,
          status: <NativeChatActionButton label={keep} onClick={() => void ask('keep')} />
        }
      },
      true
    )
  }
  if (!reachable || answer !== undefined) {
    return say(
      {
        text: t(
          'components.native-chat.move.cannotReach',
          'Can’t reach {{computer}}. The chat may already be there.',
          { computer }
        ),
        action: { ...tryAgain, onClick: () => void ask('resolve') }
      },
      true
    )
  }
  return say({
    text: t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', { computer })
  })
}
