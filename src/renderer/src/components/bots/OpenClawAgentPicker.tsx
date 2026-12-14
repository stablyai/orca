import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { GatewayAgentId } from '../../../../shared/bots/bot-record-schemas'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export function OpenClawAgentPicker({
  hostId,
  value,
  onChoose,
  fixed = false,
  disabled
}: {
  hostId: ExecutionHostId
  value?: string
  onChoose: (id: string) => void
  fixed?: boolean
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    hostId: ExecutionHostId
    attempt: number
    agents: string[] | null
  }>()
  useEffect(() => {
    if (fixed) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    async function discover(): Promise<void> {
      try {
        const { agents } = await callRuntimeRpc<{ agents: string[] }>(
          botHostTarget(hostId),
          'bots.openclaw.agents',
          {},
          { signal }
        )
        const ids = [...new Set(agents.filter((id) => GatewayAgentId.safeParse(id).success))]
        if (!signal.aborted) {
          setResult({ hostId, attempt, agents: ids })
        }
      } catch {
        if (!signal.aborted) {
          setResult({ hostId, attempt, agents: null })
        }
      }
    }
    void discover()
    return () => controller.abort()
  }, [fixed, hostId, attempt])
  const agents = fixed
    ? []
    : result?.hostId === hostId && result.attempt === attempt
      ? result.agents
      : undefined
  const placeholder =
    agents === undefined
      ? t('bots.openclaw.loading', 'Finding OpenClaw agents…')
      : t('bots.openclaw.choose', 'Choose an OpenClaw agent')
  return (
    <div className="space-y-1">
      {!fixed && agents !== undefined && !agents?.length ? (
        <div className="flex items-center justify-between gap-2">
          {agents === null ? (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'bots.openclaw.discoveryFailed',
                'Couldn’t load OpenClaw agents. Check the Gateway connection and try again.'
              )}
            </p>
          ) : (
            <p role="status" className="text-xs text-muted-foreground">
              {t('bots.openclaw.empty', 'No OpenClaw agents found on this host')}
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => setAttempt((n) => n + 1)}
          >
            {t('settings.bots.retry', 'Retry')}
          </Button>
        </div>
      ) : (
        <Select
          value={value ?? ''}
          disabled={fixed || disabled || !agents?.length}
          onValueChange={(id) => {
            if (!fixed && !disabled && agents?.includes(id)) {
              onChoose(id)
            }
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={t('bots.openclaw.agent', 'OpenClaw agent')}
            className="w-full"
          >
            <SelectValue placeholder={placeholder}>{value}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {agents?.map((agent) => (
              <SelectItem key={agent} value={agent}>
                {agent}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <p className="text-2xs text-muted-foreground">
        {t(
          'bots.openclaw.workspace',
          'Uses this agent’s Gateway workspace, model, tools and permissions, not the selected project. The agent is fixed for this bot.'
        )}
      </p>
    </div>
  )
}
