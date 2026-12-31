import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, ExternalLink, Loader2, PlugZap, XCircle } from 'lucide-react'
import type { AcpRegistryProbeResult } from '#shared/acp/acp-registry-types'
import { parseCustomAcpArgsText, parseCustomAcpEnvText } from '#shared/acp/custom-acp-agents'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { probeAcpRegistryAgent } from '@/runtime/native-chat/agent-catalogs/acp-registry-client'
import { useMcpHostPlatform } from '../mcp-servers/mcp-server-agents'

type CustomAcpProbeSectionProps = {
  target: RuntimeClientTarget
  command: string
  argsText: string
  envText: string
  disabled?: boolean
  onApplyLoginCommand: (command: string) => void
  onAppendEnvVars: (names: readonly string[]) => void
}

function CustomAcpProbeResultView({
  result,
  onApplyLoginCommand,
  onAppendEnvVars
}: {
  result: AcpRegistryProbeResult
  onApplyLoginCommand: (command: string) => void
  onAppendEnvVars: (names: readonly string[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (!result.ok) {
    return (
      <div className="flex items-start gap-2 text-xs text-destructive">
        <XCircle className="mt-0.5 size-3.5 shrink-0" />
        <span className="break-words">{result.error}</span>
      </div>
    )
  }
  return (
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
  )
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
  const platform = useMcpHostPlatform(target)
  const [probingSignature, setProbingSignature] = useState<string | null>(null)
  const [resultState, setResultState] = useState<{
    signature: string
    result: AcpRegistryProbeResult
  } | null>(null)
  const [localErrorState, setLocalErrorState] = useState<{
    signature: string
    error: string
  } | null>(null)
  const latestRequestIdRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // The probe skips the schema that drops "Copy as path" quotes on save.
  const trimmedCommand = withoutPastedWindowsPathWrapping(command).trim()
  const inputSignature = JSON.stringify({
    target,
    platform,
    command: trimmedCommand,
    argsText,
    envText
  })
  const probing = probingSignature === inputSignature
  const result = resultState?.signature === inputSignature ? resultState.result : null
  const localError = localErrorState?.signature === inputSignature ? localErrorState.error : null

  const runProbe = async (): Promise<void> => {
    if (probing || !trimmedCommand) {
      return
    }
    const signature = inputSignature
    const requestId = latestRequestIdRef.current + 1
    latestRequestIdRef.current = requestId
    const { env, invalidLines } = parseCustomAcpEnvText(envText)
    if (invalidLines.length > 0) {
      setProbingSignature(null)
      setLocalErrorState({
        signature,
        error: t(
          'settings.chat.customAcp.errorEnv',
          'Invalid environment variable line: {{line}}. Use KEY=value.',
          { line: invalidLines[0] }
        )
      })
      setResultState(null)
      return
    }
    setLocalErrorState(null)
    setProbingSignature(signature)
    await probeAcpRegistryAgent(target, {
      command: trimmedCommand,
      args: parseCustomAcpArgsText(argsText, platform),
      ...(Object.keys(env).length > 0 ? { env } : {})
    })
      .then((response) => {
        if (mountedRef.current && latestRequestIdRef.current === requestId) {
          setResultState({ signature, result: response })
        }
      })
      .catch((error: unknown) => {
        if (mountedRef.current && latestRequestIdRef.current === requestId) {
          setResultState({
            signature,
            result: {
              ok: false,
              authMethods: [],
              models: [],
              slashCommandCount: 0,
              error:
                error instanceof Error
                  ? error.message
                  : t('settings.chat.customAcp.probeFailed', 'Could not reach ACP agent.')
            }
          })
        }
      })
      .finally(() => {
        if (mountedRef.current && latestRequestIdRef.current === requestId) {
          setProbingSignature(null)
        }
      })
  }

  return (
    <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 px-3.5 py-3">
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
        <CustomAcpProbeResultView
          result={result}
          onApplyLoginCommand={onApplyLoginCommand}
          onAppendEnvVars={onAppendEnvVars}
        />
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
