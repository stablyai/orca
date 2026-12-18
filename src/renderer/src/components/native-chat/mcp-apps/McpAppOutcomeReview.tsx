// @protected-copy: clearing a receipt can allow the same tool to run again.
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { captureMcpAppPairing, pairingOptions, requirePairing } from './mcp-app-pairing'
import { rowAccess, type McpAppRow } from './mcp-app-row'
import {
  MCP_APP_CHAT_OUTCOMES_CAPABILITY,
  MCP_APP_RECEIPT_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionMcpAppCallToolResult,
  McpAppChatOutcomes
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

type Call = McpAppChatOutcomes['calls'][number]
type Pin = { pairing: ReturnType<typeof captureMcpAppPairing>; runtimeId?: string }

type Props = { target: RuntimeClientTarget; sessionId: string }

export function McpAppOutcomeReview({ target, sessionId }: Props) {
  const supported = useStructuredAgentSessionHostCapability(
    target,
    MCP_APP_CHAT_OUTCOMES_CAPABILITY
  )
  const hostId = target.kind === 'environment' ? target.environmentId : null
  return supported ? (
    <OutcomeReview
      key={JSON.stringify([hostId, sessionId])}
      load={() => loadOutcomes({ target, sessionId }, undefined)}
    />
  ) : null
}

type LoadPage = () => Promise<Page | undefined>
type Page = {
  calls: (Omit<Call, 'slot'> & { clear: LoadPage })[]
  next?: LoadPage
  unreadable?: boolean
}

export function McpAppRowOutcomeReview({ row }: { row: McpAppRow }) {
  const supported = useStructuredAgentSessionHostCapability(row.target, MCP_APP_RECEIPT_CAPABILITY)
  return supported ? <OutcomeReview load={() => loadRowOutcome(row)} /> : null
}

async function loadRowOutcome(row: McpAppRow): Promise<Page | undefined> {
  const access = await rowAccess(row, 'receipt')
  const send = async (params: { inspectOutcome: true } | { acknowledge: string }) => {
    const result = await callStructuredAgentSession<AgentSessionMcpAppCallToolResult>(
      row.target,
      'agentSession.mcpAppCallTool',
      { ...access.params, ...params },
      access.options()
    )
    requirePairing(row)
    return result
  }
  const reply = await send({ inspectOutcome: true })
  if (reply.ok) {
    return { calls: [] }
  }
  const { receipt } = reply
  if (!('unknownOutcome' in reply) || !reply.previousTool || !receipt) {
    return
  }
  return {
    calls: [
      {
        receipt,
        tool: reply.previousTool,
        running: false,
        clear: async () =>
          (await send({ acknowledge: receipt })).ok ? loadRowOutcome(row) : undefined
      }
    ]
  }
}

async function loadOutcomes(
  { target, sessionId }: Props,
  previous: Pin | undefined,
  call?: Call,
  after?: string
): Promise<Page | undefined> {
  // Acknowledgement and pagination belong to the host that supplied this page.
  let pin = previous
  if (!call && !after) {
    pin = { pairing: captureMcpAppPairing(target) }
    if (target.kind === 'environment') {
      const proof = await runtimeEnvironmentCapabilityProof(
        target.environmentId,
        MCP_APP_CHAT_OUTCOMES_CAPABILITY
      )
      if (!proof.supported || proof.pairingRevision === undefined) {
        return
      }
      requirePairing(pin)
      pin.runtimeId = proof.runtimeId
    }
  }
  if (!pin) {
    return
  }
  const current = pin
  const send = async (params: object) => {
    const result = await callStructuredAgentSession<AgentSessionMcpAppCallToolResult>(
      target,
      'agentSession.mcpAppCallTool',
      { sessionId, ...params },
      { ...pairingOptions(current), expectedEnvironmentRuntimeId: current.runtimeId }
    )
    requirePairing(current)
    return result
  }
  if (call && !(await send({ acknowledgeChatOutcome: call.receipt, slot: call.slot })).ok) {
    return
  }
  const reply = await send({ inspectChatOutcomes: true, after })
  if (!reply.ok || !reply.outcomes) {
    return
  }
  const { calls, unreadable, next } = reply.outcomes
  return {
    calls: calls.map((entry) => ({
      ...entry,
      clear: () => loadOutcomes({ target, sessionId }, pin, entry)
    })),
    unreadable,
    next: next ? () => loadOutcomes({ target, sessionId }, pin, undefined, next) : undefined
  }
}

function OutcomeReview({ load }: { load: LoadPage }) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [outcomes, setPage] = useState<Page>()
  const [confirm, setConfirm] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function review(read: LoadPage) {
    setBusy(true)
    setFailed(false)
    setConfirm(undefined)
    const next = await read().catch(() => undefined)
    setPage(next)
    setFailed(!next)
    setBusy(false)
  }
  const nextPage = outcomes?.next
  return (
    <div className="scrollbar-sleek max-h-48 overflow-y-auto border-t border-border px-3 py-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={busy}
        onClick={() => void review(load)}
      >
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
              <Button
                type="button"
                size="xs"
                disabled={busy}
                onClick={() => void review(call.clear)}
              >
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
      {nextPage ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void review(nextPage)}
        >
          {t('components.native-chat.mcpApp.nextCalls', 'Next calls')}
        </Button>
      ) : null}
    </div>
  )
}
