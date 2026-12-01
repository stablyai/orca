import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useTranslate } from '@/i18n/use-translate'
import { structuredSessionOperationId } from '../../structured/writes/structured-agent-session-operation-id'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type {
  AgentSessionMutationResult,
  AgentSessionPendingProviderSwitchSummary,
  AgentSessionSwitchProviderResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'

export type NativeChatHarnessSwitchControl = {
  /** Currently active harness of this chat on the host. */
  activeAgent: string
  /** Staged harness while a running turn finishes on `activeAgent`, or null. */
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null
  /** Effective harness displayed in the composer switcher pill. */
  selectedAgent: string
  /** True while a switchProvider RPC is in flight. */
  switching: boolean
  /** Worktree owning this chat; used to load multi-agent inventory only when the popover opens. */
  worktreeId?: string
  /** Execution target owning this chat; used for remote detection when no worktreeId exists. */
  target?: RuntimeClientTarget
  /** Supplied entries for fixtures/tests; production loads lazily on popover open. */
  entries?: AgentPickerEntry[]
  /** Requests an in-chat harness switch (immediate if idle, staged if a turn is running). */
  switchTo: (agent: string, options?: Readonly<Record<string, string>>) => Promise<boolean>
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null
  fence: number | null
  worktreeId?: string
  transportEnabled: boolean
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const {
    sessionId,
    target,
    activeAgent,
    pendingSwitch,
    fence,
    worktreeId,
    transportEnabled,
    onSwitched
  } = args
  const t = useTranslate()
  const remoteSupported =
    useStructuredAgentSessionHostCapabilityState(
      target.kind === 'local' ? null : target,
      AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
    ) === 'supported'
  const supported = target.kind === 'local' || remoteSupported
  const [switching, setSwitching] = useState(false)
  const inFlightRef = useRef(0)
  const fenceRef = useRef(fence)
  fenceRef.current = fence
  const onSwitchedRef = useRef(onSwitched)
  onSwitchedRef.current = onSwitched

  const switchTo = useCallback(
    async (agent: string, options?: Readonly<Record<string, string>>): Promise<boolean> => {
      if (!transportEnabled) {
        return false
      }
      const token = ++inFlightRef.current
      setSwitching(true)
      try {
        const result = await callRuntimeRpc<
          AgentSessionMutationResult<AgentSessionSwitchProviderResult>
        >(target, 'agentSession.switchProvider', {
          envelope: {
            sessionId,
            clientOperationId: structuredSessionOperationId(),
            expectedRuntimeFence: fenceRef.current
          },
          agent,
          ...(options && Object.keys(options).length > 0 ? { options } : {})
        })
        if (!result.ok) {
          toast.error(
            result.refusal.message ||
              t('components.native-chat.harnessSwitch.failed', 'Could not switch agent')
          )
          return false
        }
        onSwitchedRef.current?.()
        return true
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : t('components.native-chat.harnessSwitch.failed', 'Could not switch agent')
        toast.error(message)
        return false
      } finally {
        if (inFlightRef.current === token) {
          setSwitching(false)
        }
      }
    },
    [sessionId, target, transportEnabled, t]
  )

  return useMemo(() => {
    if (!supported) {
      return null
    }
    return {
      activeAgent,
      pendingSwitch,
      selectedAgent: pendingSwitch?.agent ?? activeAgent,
      switching,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo
    }
  }, [supported, activeAgent, pendingSwitch, switching, target, worktreeId, switchTo])
}
