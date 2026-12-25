// A custom ACP agent's health on its host: it starts, answers ACP, is signed in; and its sign-ins.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import type { CustomAcpAgentId } from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
import type {
  CustomAcpAgentHealth,
  CustomAcpAuthMethod
} from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent-health'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import { customAcpAgentCommandLine } from './custom-acp-agent-draft'
import { errorMessage } from '../../../../../../shared/errors/error-message'

const CHECK_TIMEOUT_MS = 3 * 60_000
// The host waits up to five minutes for sign-in, plus a minute each to start and open a session.
const SIGN_IN_TIMEOUT_MS = 8 * 60_000

type Busy = { kind: 'check' } | { kind: 'signIn'; methodId: string; checkedAt: number } | null

async function runHealth(
  target: RuntimeClientTarget,
  agent: CustomAcpAgentId,
  busy: NonNullable<Busy>
): Promise<{ health: CustomAcpAgentHealth } | { error: string }> {
  try {
    return {
      health:
        busy.kind === 'check'
          ? await callRuntimeRpc<CustomAcpAgentHealth>(
              target,
              'customAcpAgent.check',
              { agent },
              { timeoutMs: CHECK_TIMEOUT_MS }
            )
          : await callRuntimeRpc<CustomAcpAgentHealth>(
              target,
              'customAcpAgent.signIn',
              { agent, methodId: busy.methodId, checkedAt: busy.checkedAt },
              { timeoutMs: SIGN_IN_TIMEOUT_MS }
            )
    }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

function HealthLine({ ok, children }: { ok: boolean | null; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      {ok === null ? (
        <span className="size-3.5" />
      ) : ok ? (
        <Check className="size-3.5 text-muted-foreground" />
      ) : (
        <X className="size-3.5 text-destructive" />
      )}
      <span className={cn(ok === false ? 'text-destructive' : 'text-foreground/90')}>
        {children}
      </span>
    </div>
  )
}

export function CustomAcpAgentHealthPanel({
  target,
  agent
}: {
  target: RuntimeClientTarget
  agent: CustomAcpAgentId
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [health, setHealth] = useState<CustomAcpAgentHealth | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [failure, setFailure] = useState<string | null>(null)
  // Callers rebuild the target each render; the host it names is what matters.
  const targetKey = target.kind === 'local' ? '' : target.environmentId
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  })

  useEffect(() => {
    let cancelled = false
    void callRuntimeRpc<{ health: CustomAcpAgentHealth | null }>(
      targetRef.current,
      'customAcpAgent.health',
      {
        agent
      }
    )
      .then((answer) => !cancelled && setHealth(answer.health))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [targetKey, agent])

  const run = useCallback(
    async (next: NonNullable<Busy>): Promise<void> => {
      setBusy(next)
      setFailure(null)
      const answer = await runHealth(targetRef.current, agent, next)
      setBusy(null)
      if ('error' in answer) {
        setFailure(answer.error)
      } else {
        setHealth(answer.health)
      }
    },
    [agent]
  )

  const authLabel =
    health?.auth === 'signed-in'
      ? t('settings.agents.customAcp.health.signedIn', 'Signed in')
      : health?.auth === 'needs-sign-in'
        ? t('settings.agents.customAcp.health.needsSignIn', 'Needs sign-in')
        : t('settings.agents.customAcp.health.authUnknown', 'Sign-in not known')
  const signInMethods = health?.authMethods ?? []

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 text-xs text-muted-foreground">
          {health
            ? t('settings.agents.customAcp.health.checkedAt', 'Checked {{value0}}', {
                value0: new Date(health.checkedAt).toLocaleString(locale)
              })
            : t(
                'settings.agents.customAcp.health.never',
                'Not checked yet. Checking starts the agent on its host and opens a session in an empty folder.'
              )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy !== null}
          onClick={() => void run({ kind: 'check' })}
        >
          {busy?.kind === 'check' ? <Loader2 className="animate-spin" /> : null}
          {t('settings.agents.customAcp.health.check', 'Check')}
        </Button>
      </div>
      {health ? (
        <div className="space-y-1">
          <HealthLine ok={health.spawned}>
            {t('settings.agents.customAcp.health.spawned', 'Starts')}
          </HealthLine>
          <HealthLine ok={health.spawned ? health.initialized : null}>
            {health.agentInfo
              ? t('settings.agents.customAcp.health.initializedAs', 'Answers ACP as {{value0}}', {
                  value0: [health.agentInfo.name, health.agentInfo.version]
                    .filter(Boolean)
                    .join(' ')
                })
              : t('settings.agents.customAcp.health.initialized', 'Answers ACP')}
          </HealthLine>
          <HealthLine ok={health.auth === 'unknown' ? null : health.auth === 'signed-in'}>
            {authLabel}
          </HealthLine>
          {health.error ? (
            <p className="text-xs break-words text-destructive">
              {t('settings.agents.customAcp.health.lastError', 'Last error: {{value0}}', {
                value0: health.error
              })}
            </p>
          ) : null}
        </div>
      ) : null}
      {health && signInMethods.length > 0 && health.auth !== 'signed-in' ? (
        <div className="space-y-1.5 pt-1">
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.agents.customAcp.health.signInOnHost',
              'Sign-in runs on the agent’s host; a browser sign-in opens there.'
            )}
          </p>
          {signInMethods.map((method) => (
            <SignInMethodRow
              key={method.id}
              method={method}
              busy={busy}
              onSignIn={() =>
                void run({ kind: 'signIn', methodId: method.id, checkedAt: health.checkedAt })
              }
            />
          ))}
        </div>
      ) : null}
      {failure ? <p className="text-xs break-words text-destructive">{failure}</p> : null}
    </div>
  )
}

function SignInMethodRow({
  method,
  busy,
  onSignIn
}: {
  method: CustomAcpAuthMethod
  busy: Busy
  onSignIn: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const signingIn = busy?.kind === 'signIn' && busy.methodId === method.id
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium">{method.name}</div>
        {method.description ? (
          <div className="text-xs text-muted-foreground">{method.description}</div>
        ) : null}
        {method.terminal ? (
          <>
            <div className="text-xs text-muted-foreground">
              {method.terminal.commandLine && method.terminal.shell === 'powershell'
                ? t(
                    'settings.agents.customAcp.health.terminalSignInPowerShell',
                    'Run this in PowerShell on the agent’s host:'
                  )
                : t(
                    'settings.agents.customAcp.health.terminalSignIn',
                    'Run this in a terminal on the agent’s host:'
                  )}
            </div>
            <div className="font-mono text-xs break-all text-foreground/90 select-text">
              {method.terminal.commandLine ?? customAcpAgentCommandLine(method.terminal)}
            </div>
          </>
        ) : null}
      </div>
      {method.terminal ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy !== null}
          onClick={onSignIn}
        >
          {signingIn ? <Loader2 className="animate-spin" /> : null}
          {t('settings.agents.customAcp.health.signIn', 'Sign in')}
        </Button>
      )}
    </div>
  )
}
