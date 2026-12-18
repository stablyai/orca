// @protected-copy: clearing a receipt can allow the same tool to run again.
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { MCP_APP_CHAT_OUTCOMES_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionMcpAppCallToolResult,
  McpAppChatOutcomes
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

type Call = McpAppChatOutcomes['calls'][number]
type Pin = { expectedEnvironmentPairingRevision?: number; expectedEnvironmentRuntimeId?: string }

type Props = { target: RuntimeClientTarget; sessionId: string }

export function McpAppOutcomeReview({ target, sessionId }: Props) {
  const supported = useStructuredAgentSessionHostCapability(
    target,
    MCP_APP_CHAT_OUTCOMES_CAPABILITY
  )
  const hostId = target.kind === 'environment' ? target.environmentId : null
  return supported ? (
    <ChatOutcomes key={JSON.stringify([hostId, sessionId])} sessionId={sessionId} target={target} />
  ) : null
}

type Page = { outcomes: McpAppChatOutcomes; pin: Pin }

async function loadOutcomes(
  { target, sessionId }: Props,
  previous: Pin | undefined,
  call?: Call,
  after?: string
): Promise<Page | undefined> {
  // Acknowledgement and pagination belong to the host that supplied this page.
  let pin = previous
  if (!call && !after) {
    pin = {}
    if (target.kind === 'environment') {
      const proof = await runtimeEnvironmentCapabilityProof(
        target.environmentId,
        MCP_APP_CHAT_OUTCOMES_CAPABILITY
      )
      if (!proof.supported || proof.pairingRevision === undefined) {
        return
      }
      pin = {
        expectedEnvironmentPairingRevision: proof.pairingRevision,
        expectedEnvironmentRuntimeId: proof.runtimeId
      }
    }
  }
  if (!pin) {
    return
  }
  const send = (params: object) =>
    callStructuredAgentSession<AgentSessionMcpAppCallToolResult>(
      target,
      'agentSession.mcpAppCallTool',
      { sessionId, ...params },
      pin
    )
  if (call && !(await send({ acknowledgeChatOutcome: call.receipt, slot: call.slot })).ok) {
    return
  }
  const reply = await send({ inspectChatOutcomes: true, after })
  return reply.ok && reply.outcomes ? { outcomes: reply.outcomes, pin } : undefined
}

function ChatOutcomes({ target, sessionId }: Props) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [page, setPage] = useState<Page>()
  const [confirm, setConfirm] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function review(call?: Call, after?: string) {
    setBusy(true)
    setFailed(false)
    setConfirm(undefined)
    const next = await loadOutcomes({ target, sessionId }, page?.pin, call, after).catch(
      () => undefined
    )
    setPage(next)
    setFailed(!next)
    setBusy(false)
  }
  const outcomes = page?.outcomes
  return (
    <div className="scrollbar-sleek max-h-48 overflow-y-auto border-t border-border px-3 py-1">
      <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => void review()}>
        {t('components.native-chat.mcpApp.reviewCalls', 'Check unconfirmed app calls')}
      </Button>
      <div role="status">
        {failed || outcomes?.unreadable
          ? t(
              'components.native-chat.mcpApp.reviewFailed',
              'Some calls could not be verified. Check again.'
            )
          : null}
        {outcomes && !outcomes.unreadable && !outcomes.next && !outcomes.calls.length
          ? t('components.native-chat.mcpApp.noCalls', 'No unconfirmed calls on this page.')
          : null}
      </div>
      {outcomes?.calls.map((call) => (
        <div key={call.receipt} className="border-t border-border py-1">
          <div className="break-all">
            <bdi>{call.tool}</bdi>{' '}
            {call.startedAt ? new Date(call.startedAt).toLocaleString(intlLocale) : null}
          </div>
          <div className="break-all text-muted-foreground">{call.receipt}</div>
          {call.running ? (
            t('components.native-chat.mcpApp.callRunning', 'Call in progress')
          ) : confirm === call.receipt ? (
            <>
              <p>
                {t(
                  'components.native-chat.mcpApp.verifyCall',
                  'Verify this call with the provider first. Clearing its receipt allows another call. It does not undo or repeat the action.'
                )}
              </p>
              <Button type="button" size="xs" disabled={busy} onClick={() => void review(call)}>
                {t(
                  'components.native-chat.mcpApp.clearCall',
                  'I verified this call. Clear receipt'
                )}
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setConfirm(undefined)}>
                {t('components.native-chat.mcpApp.keepCall', 'Keep receipt')}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => setConfirm(call.receipt)}
            >
              {t('components.native-chat.mcpApp.reviewCall', 'Review call')}
            </Button>
          )}
        </div>
      ))}
      {outcomes?.next ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void review(undefined, outcomes.next)}
        >
          {t('components.native-chat.mcpApp.nextCalls', 'Next calls')}
        </Button>
      ) : null}
    </div>
  )
}
