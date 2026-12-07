import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { onAgentSessionPublicationInvalidated } from '../runtime/agent-session/agent-session-publication-fence'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sessionCrewChanges } from '../runtime/orchestration/crew/crew-changes'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type Watch = (revoke: () => void) => () => void

export function knowledgeAuthorityWatch(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'> &
    Partial<
      Pick<OrcaRuntimeService, 'onBotsWritten' | 'onClientEvent' | 'getExternalConversationSeam'>
    >,
  authority: {
    assertCurrent: () => void
    revalidate?: () => Promise<void>
    watchRevocation?: Watch
  },
  scope: {
    sessions?: readonly string[]
    turns?: readonly string[]
    dispatches?: readonly string[]
    botId?: string
    remote?: boolean
    environmentId?: string
  } = {}
): Watch {
  return (revoke) => {
    const db = runtime.getOrchestrationDb()
    let active = true
    let scheduled = false
    let mutationScheduled = false
    let checking = false
    let dirty = false
    const invalidate = () => {
      if (active) {
        active = false
        revoke()
      }
    }
    const check = () => {
      if (!active) {
        return
      }
      try {
        authority.assertCurrent()
      } catch {
        invalidate()
        return
      }
      dirty = true
      if (scheduled || checking) {
        return
      }
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (!active) {
          return
        }
        checking = true
        void (async () => {
          while (dirty && active) {
            dirty = false
            authority.assertCurrent()
            await authority.revalidate?.()
            if (runtime.getOrchestrationDb() !== db) {
              throw new Error('Knowledge runtime changed')
            }
            authority.assertCurrent()
          }
        })()
          .catch(invalidate)
          .finally(() => {
            checking = false
            if (dirty && active) {
              check()
            }
          })
      })
    }
    const afterMutation = () => {
      if (!active || mutationScheduled) {
        return
      }
      mutationScheduled = true
      queueMicrotask(() => {
        mutationScheduled = false
        check()
      })
    }
    const store = getStructuredAgentSessionHost()?.deps.store
    const sessions = scope.sessions
    const conversations = (sessions ?? []).flatMap((id) => {
      const target = runtime.getExternalConversationSeam?.()?.replyTarget(chatPaneKey(id))?.key
      return target ? [JSON.stringify(['conversation', target.source, target.externalId])] : []
    })
    const disposers = [
      db.onClose(invalidate),
      db.crewChanges.subscribe(afterMutation),
      sessionCrewChanges.subscribe(afterMutation),
      onAgentSessionPublicationInvalidated(
        [
          ...(scope.botId ? [JSON.stringify(['bot', scope.botId])] : []),
          ...(scope.dispatches ?? []).map((id) => JSON.stringify(['worker', id])),
          ...conversations
        ],
        afterMutation
      ),
      authority.watchRevocation?.(invalidate),
      runtime.onBotsWritten?.(check),
      onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots, check),
      runtime.onClientEvent?.(
        (event) => {
          if (
            event.type === 'reposChanged' ||
            (event.type === 'settingsChanged' && event.keys.includes('botsEnabled'))
          ) {
            afterMutation()
          }
        },
        { consumesTerminalSideEffects: false }
      ),
      store?.onRecordsChanged((ids) => {
        if (!sessions || ids.some((id) => sessions.includes(id))) {
          check()
        }
      }),
      store?.onAcceptedSend((id) => {
        if (scope.turns?.includes(id)) {
          invalidate()
        }
      }),
      scope.remote
        ? onRuntimeEnvironmentTransportGenerationRetired((id) => {
            if (!scope.environmentId || id === scope.environmentId) {
              invalidate()
            }
          })
        : undefined
    ]
    check()
    return () => {
      active = false
      for (const dispose of disposers) {
        dispose?.()
      }
    }
  }
}
