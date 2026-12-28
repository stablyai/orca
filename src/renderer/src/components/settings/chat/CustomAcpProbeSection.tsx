import { useState } from 'react'
import { CheckCircle2, ExternalLink, Loader2, PlugZap, XCircle } from 'lucide-react'
import type { AcpRegistryProbeResult } from '#shared/acp/acp-registry-types'
import { parseCustomAcpArgsText, parseCustomAcpEnvText } from '#shared/acp/custom-acp-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { probeAcpRegistryAgent } from '@/runtime/native-chat/agent-catalogs/acp-registry-client'

type CustomAcpProbeSectionProps = {
  target: RuntimeClientTarget
  command: string
  argsText: string
  envText: string
  disabled?: boolean
  onApplyLoginCommand: (command: string) => void
  onAppendEnvVars: (names: readonly string[]) => void
}

export function CustomAcpProbeSection({
  target,
  command,
  argsText,
  envText,
  disabled,
  onApplyLoginCommand,
  onAppendEnvVars
}: CustomAcpProbeSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [probing, setProbing] = useState(false)
  const [result, setResult] = useState<AcpRegistryProbeResult | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)

  const trimmedCommand = command.trim()

  const runProbe = async (): Promise<void> => {
    if (probing || !trimmedCommand) {
      return
    }
    const { env, invalidLines } = parseCustomAcpEnvText(envText)
    if (invalidLines.length > 0) {
      setLocalError(
        t(
          'settings.chat.customAcp.errorEnv',
          'Invalid environment variable line: {{line}}. Use KEY=value.',
          { line: invalidLines[0] }
        )
      )
      setResult(null)
      return
    }
    setLocalError(null)
    setProbing(true)
    await probeAcpRegistryAgent(target, {
      command: trimmedCommand,
      args: parseCustomAcpArgsText(argsText),
      ...(Object.keys(env).length > 0 ? { env } : {})
    })
      .then((response) => {
        setResult(response)
      })
      .catch((error: unknown) => {
        setResult({
          ok: false,
          authMethods: [],
          models: [],
          slashCommandCount: 0,
          error:
            error instanceof Error
              ? error.message
              : t('settings.chat.customAcp.probeFailed', 'Could not reach ACP agent.')
        })
      })
      .finally(() => {
        setProbing(false)
      })
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card/40 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-foreground">
          {t('settings.chat.customAcp.probeTitle', 'Connection check')}
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled || probing || !trimmedCommand}
          onClick={() => void runProbe()}
        >
          {probing ? <Loader2 className="size-3 animate-spin" /> : <PlugZap className="size-3" />}
          {probing
            ? t('settings.chat.customAcp.probing', 'Testing…')
            : t('settings.chat.customAcp.probeButton', 'Test connection')}
        </Button>
      </div>

      {localError ? <p className="text-xs text-destructive">{localError}</p> : null}

      {result ? (
        result.ok ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5 text-foreground">
              <CheckCircle2 className="size-3.5 shrink-0 text-status-success" />
              <span className="font-medium">
                {result.agentName
                  ? result.agentVersion
                    ? `${result.agentName} v${result.agentVersion}`
                    : result.agentName
                  : t('settings.chat.customAcp.probeConnected', 'ACP handshake succeeded')}
              </span>
              {result.models.length > 0 ? (
                <Badge variant="referenceLabel">
                  {t('settings.chat.customAcp.probeModels', '{{count}} models', {
                    count: result.models.length
                  })}
                </Badge>
              ) : null}
              {result.slashCommandCount > 0 ? (
                <Badge variant="referenceLabel">
                  {t('settings.chat.customAcp.probeCommands', '{{count}} commands', {
                    count: result.slashCommandCount
                  })}
                </Badge>
              ) : null}
              {result.authRequired ? (
                <Badge variant="accountTag">
                  {t('settings.chat.customAcp.probeAuthRequired', 'Sign-in required')}
                </Badge>
              ) : null}
            </div>

            {result.authMethods.length > 0 ? (
              <div className="space-y-1.5 border-t border-border/60 pt-2">
                {result.authMethods.map((method) => (
                  <div
                    key={method.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">{method.name}</span>
                      {method.envVarNames?.length ? (
                        <span className="ml-1.5 font-mono text-[11px]">
                          {method.envVarNames.join(', ')}
                        </span>
                      ) : method.command ? (
                        <span className="ml-1.5 font-mono text-[11px]">{method.command}</span>
                      ) : method.description ? (
                        <span className="ml-1.5">{method.description}</span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {method.envVarNames?.length ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => onAppendEnvVars(method.envVarNames ?? [])}
                        >
                          {t('settings.chat.customAcp.probeAddEnv', 'Add to env')}
                        </Button>
                      ) : null}
                      {method.command ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => onApplyLoginCommand(method.command!)}
                        >
                          {t('settings.chat.customAcp.probeUseSignIn', 'Use sign-in')}
                        </Button>
                      ) : null}
                      {method.link ? (
                        <a
                          href={method.link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-foreground underline underline-offset-2"
                        >
                          {t('settings.chat.customAcp.probeGetKey', 'Key')}
                          <ExternalLink className="size-2.5" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex items-start gap-2 text-xs text-destructive">
            <XCircle className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-words">{result.error}</span>
          </div>
        )
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.chat.customAcp.probeHint',
            'Verify the command starts over stdio ACP and inspect reported models or sign-in methods.'
          )}
        </p>
      )}
    </div>
  )
}
