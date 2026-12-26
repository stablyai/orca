import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useTranslate } from '@/i18n/use-translate'
import {
  getStructuredLaunchStateBySessionId,
  subscribeStructuredAgentLaunchStatus
} from '@/lib/agent-session/launch/structured-agent-session-launch-state-store'
import {
  setLaunchClaudeAccount,
  takesLaunchClaudeAccount,
  useLaunchClaudeAccount
} from '@/lib/agent-session/launch/structured-launch-claude-account'
import type { AgentSessionOptionsResult } from '../../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The account one Claude chat runs on, apart from its project's default. */
export type NativeChatClaudeChatAccountControl = {
  /** The chat's own account; null follows its project's, group's or the selected account. */
  chosen: string | null
  /** A chat holding a conversation resumes it only on an account that shares its history. */
  hasConversation: boolean
  /** Before its first message the choice rides on the create; after, the host saves it. */
  beforeCreate: boolean
  pick: (accountId: string | null) => Promise<void>
}

/** A pick shows until the host answers it; `settled` once its own request has. */
type ChatAccountPick = { value: string | null; over: unknown; token: number; settled: boolean }

function subscribeLaunches(listener: () => void): () => void {
  return subscribeStructuredAgentLaunchStatus(() => listener())
}

function launchNamesAccount(sessionId: string): boolean {
  const launch = getStructuredLaunchStateBySessionId(sessionId)
  return Boolean(
    launch && launch.intent.createPrepared !== true && takesLaunchClaudeAccount(launch.intent)
  )
}

/** Undefined where no per-chat choice applies: another agent, a paired host (whose account ids
 *  this window must not name), a WSL chat, or a host that routes no accounts. */
export function useNativeChatClaudeChatAccount(args: {
  sessionId: string
  agent: string
  target: RuntimeClientTarget
  hostChoice: AgentSessionOptionsResult['claudeChatAccount']
  rereadOptions?: () => void
}): NativeChatClaudeChatAccountControl | undefined {
  const { sessionId, agent, target, hostChoice, rereadOptions } = args
  const t = useTranslate()
  const pending = useLaunchClaudeAccount(sessionId)
  const beforeCreate = useSyncExternalStore(subscribeLaunches, () => launchNamesAccount(sessionId))
  // The host's answer arrives with the next options read; until then the pick shows. A newer
  // answer retires a settled pick for good, so a later answer can never bring it back; one still
  // in flight keeps showing, since that answer predates it.
  const [picked, setPicked] = useState<ChatAccountPick | null>(null)
  const picks = useRef(0)
  const hostChosen = hostChoice?.chosen
  const [seen, setSeen] = useState({ sessionId, hostChosen })
  if (seen.sessionId !== sessionId || seen.hostChosen !== hostChosen) {
    setSeen({ sessionId, hostChosen })
    if (picked) {
      // The view can move to another chat without remounting; a pick never follows it there.
      setPicked(
        picked.settled || seen.sessionId !== sessionId ? null : { ...picked, over: hostChosen }
      )
    }
  }
  const hasConversation = hostChoice?.hasConversation === true
  return useMemo((): NativeChatClaudeChatAccountControl | undefined => {
    if (agent !== 'claude' || target.kind !== 'local') {
      return undefined
    }
    if (beforeCreate) {
      return {
        chosen: pending?.accountId ?? null,
        hasConversation: false,
        beforeCreate: true,
        pick: async (accountId) =>
          setLaunchClaudeAccount(sessionId, accountId ? { kind: 'managed', accountId } : null)
      }
    }
    if (hostChosen === undefined) {
      return undefined
    }
    return {
      chosen: picked && picked.over === hostChosen ? picked.value : hostChosen,
      hasConversation,
      beforeCreate: false,
      pick: async (accountId) => {
        picks.current += 1
        const token = picks.current
        setPicked({ value: accountId, over: hostChosen, token, settled: false })
        // Only this pick's own state: a newer pick outlives an older one's answer or failure.
        const own = (next: (pick: ChatAccountPick) => ChatAccountPick | null) =>
          setPicked((current) => (current?.token === token ? next(current) : current))
        try {
          await callStructuredAgentSession(target, 'agentSession.setClaudeAccount', {
            sessionId,
            account: accountId ? { kind: 'managed', accountId } : null
          })
          own((pick) => ({ ...pick, settled: true }))
        } catch {
          own(() => null)
          toast.error(
            t(
              'components.native-chat.claudeAccountChip.saveFailed',
              'Could not change the Claude account for this chat.'
            )
          )
        }
        rereadOptions?.()
      }
    }
  }, [
    agent,
    target,
    beforeCreate,
    pending?.accountId,
    sessionId,
    hostChosen,
    hasConversation,
    picked,
    rereadOptions,
    t
  ])
}
