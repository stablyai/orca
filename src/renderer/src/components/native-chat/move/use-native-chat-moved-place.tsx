import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  clearChatMoveRun,
  readChatMoveRun,
  runChatMove,
  subscribeChatMoveRuns
} from '@/runtime/native-chat/chat-move-runs'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { retainNativeChatHostOutage } from '@/runtime/native-chat/status/native-chat-host-outage-latch'
import { COMPUTER_FIELDS, environmentOfComputer } from '@/runtime/native-chat/status/moved-chats'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useRuntimeHostConfirmedConnected } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { useSessionFeed } from '../session/status/structured-agent-session-status-hooks'
import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { moveChatDraft } from '@/lib/agent-session/launch/structured-chat-moved-project'
import { followMovedChat } from './follow-moved-chat'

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

/** For a chat that went to another computer: takes the person there, or says why it can't. The chat
 *  that arrived takes over the unsent draft whenever it is shown, however it was opened. */
export function useNativeChatMovedPlace(
  {
    sessionId,
    tabId,
    target,
    isVisible
  }: Pick<NativeChatStructuredViewProps, 'sessionId' | 'tabId' | 'target' | 'isVisible'>,
  worktreeId: string | null
): {
  notices: NativeChatComposerNotice[]
  sendBlockedReason: string
} | null {
  const t = useTranslate()
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const read = () => feed.getNamingSnapshot().get(sessionId)?.movedTo
  const movedTo = useSyncExternalStore(subscribe, read, read)
  const readFrom = () => feed.getNamingSnapshot().get(sessionId)?.movedFrom
  const movedFrom = useSyncExternalStore(subscribe, readFrom, readFrom)
  useEffect(() => {
    if (isVisible && movedFrom && worktreeId) {
      const executionHostId = executionHostIdForStructuredTarget(target)
      void moveChatDraft({ sessionId, worktreeId, executionHostId }, movedFrom)
    }
  }, [isVisible, movedFrom, sessionId, target, worktreeId])
  const environmentId = useAppStoreFieldsWhen(
    movedTo !== undefined,
    COMPUTER_FIELDS,
    (state) => movedTo && environmentOfComputer(state, movedTo.installationId),
    undefined
  )
  const pairedAs = useAppStoreFieldsWhen(
    Boolean(environmentId),
    EXECUTION_HOST_LABEL_FIELDS,
    (state) =>
      environmentId &&
      selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId)),
    undefined
  )
  const connected = useRuntimeHostConfirmedConnected(environmentId || null)
  const there = useMemo(
    (): RuntimeClientTarget =>
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
    [environmentId]
  )
  // Said only once a lost connection lasts, as in any chat on that computer.
  const outage = useNativeChatHostOutage(there)
  useEffect(
    () => (environmentId ? retainNativeChatHostOutage(environmentId) : undefined),
    [environmentId]
  )
  const run = useSyncExternalStore(subscribeChatMoveRuns, () => readChatMoveRun(sessionId))
  const reachable = environmentId === '' || connected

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
    clearChatMoveRun(sessionId)
    return () => clearChatMoveRun(sessionId)
  }, [sessionId, shown])
  useEffect(() => {
    if (shown && state === 'locked' && !run && reachable) {
      void ask('resolve')
    }
  }, [ask, reachable, run, shown, state])

  const continuesAs = state === 'moved' && shown && reachable ? movedTo?.sessionId : undefined
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<'deleted' | 'failed'>()
  useEffect(() => {
    if (!continuesAs) {
      return
    }
    let current = true
    void followMovedChat({ sessionId, tabId }, continuesAs, there)
      .catch(() => 'failed' as const)
      .then((result) => {
        if (current && result !== 'opened') {
          setFailure(result)
        }
      })
    return () => {
      current = false
      setFailure(undefined)
    }
  }, [attempt, continuesAs, sessionId, tabId, there])

  const asking = run && !run.result ? run.params.action : undefined
  const moving = asking === 'start' || asking === 'retry'
  if (!movedTo && !moving) {
    return null
  }
  const computer = pairedAs || movedTo?.label || run?.params.targetLabel
  const say = (text: string, action?: NativeChatComposerNotice['action'], unsure = false) => ({
    sendBlockedReason: text,
    notices: [
      unsure
        ? { key: 'chat-move', text, action, kind: 'host' as const, tone: 'muted' as const }
        : { key: 'chat-move', text, action, kind: 'move' as const }
    ]
  })
  const again = (onClick: () => void) => ({
    label: t('components.native-chat.move.tryAgain', 'Try again'),
    onClick
  })
  if (state === 'moved') {
    if (environmentId === null) {
      return say(
        t(
          'components.native-chat.move.unpaired',
          'This chat is on {{computer}}, which is no longer paired.',
          { computer }
        )
      )
    }
    if (failure === 'deleted') {
      return say(
        t('components.native-chat.move.deleted', 'This chat was deleted on {{computer}}.', {
          computer
        })
      )
    }
    const line = say(
      t('components.native-chat.move.continuesOn', 'Continues on {{computer}}', { computer }),
      environmentId && !failure
        ? {
            label: t('components.native-chat.move.connect', 'Connect'),
            onClick: () => void connectRuntimeHostAndReloadProjects(environmentId)
          }
        : again(() => setAttempt((count) => count + 1))
    )
    return outage || failure ? line : { ...line, notices: [] }
  }
  const keeping = asking === 'keep'
  if (keeping || run?.result?.reason === 'absent') {
    const keep = (
      <NativeChatActionButton
        label={t('components.native-chat.move.keepHere', 'Keep it here')}
        disabled={keeping}
        onClick={() => void ask('keep')}
      />
    )
    return say(
      t('components.native-chat.move.notThere', 'The chat isn’t on {{computer}}.', { computer }),
      { ...again(() => void ask('retry')), disabled: keeping, status: keep },
      true
    )
  }
  const unsure = run?.result?.state === 'locked' || run?.result?.state === 'failed'
  if (!moving && (environmentId == null || outage || unsure)) {
    return say(
      t(
        'components.native-chat.move.cannotReach',
        'Can’t reach {{computer}}. The chat may already be there.',
        { computer }
      ),
      again(() => void ask('resolve')),
      true
    )
  }
  return say(t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', { computer }))
}
