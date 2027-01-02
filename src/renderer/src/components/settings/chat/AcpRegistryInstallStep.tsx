import { useEffect, useId, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  formatAcpRegistryLaunchPreview,
  preferredAcpRegistryDistribution,
  type AcpRegistryCatalogEntry,
  type AcpRegistryDistributionKind
} from '#shared/acp/acp-registry-types'
import {
  formatCustomAcpEnvText,
  parseCustomAcpEnvText,
  type CustomAcpAgentConfig
} from '#shared/acp/custom-acp-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { BotAppStepHeader, BotAppStepHeading } from '@/components/bots/apps/BotAppStepParts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DialogError } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { installAcpRegistryAgent } from '@/runtime/native-chat/agent-catalogs/acp-registry-client'
import { AcpRegistryAgentMark } from './AcpRegistryAgentMark'

function distributionOptions(entry: AcpRegistryCatalogEntry): AcpRegistryDistributionKind[] {
  const options: AcpRegistryDistributionKind[] = []
  if (entry.binary) {
    options.push('binary')
  }
  if (entry.npx) {
    options.push('npx')
  }
  if (entry.uvx) {
    options.push('uvx')
  }
  return options
}

function defaultEnvForDistribution(
  entry: AcpRegistryCatalogEntry,
  distribution: AcpRegistryDistributionKind
): string {
  const env =
    distribution === 'binary'
      ? entry.binary?.env
      : distribution === 'npx'
        ? entry.npx?.env
        : entry.uvx?.env
  return formatCustomAcpEnvText(env)
}

function distributionLabel(kind: AcpRegistryDistributionKind, t: Translate): string {
  switch (kind) {
    case 'binary':
      return t('settings.chat.acpRegistry.distBinary', 'Managed binary')
    case 'npx':
      return t('settings.chat.acpRegistry.distNpx', 'npx')
    case 'uvx':
      return t('settings.chat.acpRegistry.distUvx', 'uvx')
  }
}

function AcpRegistryTrustNotice({
  distribution,
  hasSha256,
  hostLabel,
  version
}: {
  distribution: AcpRegistryDistributionKind
  hasSha256: boolean
  hostLabel: string
  version: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (distribution === 'binary' && hasSha256) {
    return null
  }
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2.5 text-xs text-status-warning-text">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {distribution === 'binary'
          ? t(
              'settings.chat.acpRegistry.checksumSidecarNotice',
              'This publisher does not list an inline SHA-256 in the registry. Orca will check for a .sha256 file or a GitHub release digest before adding and cancel if neither is published.'
            )
          : t(
              'settings.chat.acpRegistry.managedPackageTrustNotice',
              'Installs an isolated managed {{runner}} package on {{host}} pinned to v{{version}}. Only add packages from publishers you trust.',
              { runner: distribution, host: hostLabel, version }
            )}
      </span>
    </div>
  )
}

export function AcpRegistryInstallStep({
  entry,
  target,
  hostLabel,
  onDirtyChange,
  onBack,
  onClose,
  onInstalled
}: {
  entry: AcpRegistryCatalogEntry
  target: RuntimeClientTarget
  hostLabel: string
  onDirtyChange: (dirty: boolean) => void
  onBack: () => void
  onClose: () => void
  onInstalled: (agent: CustomAcpAgentConfig) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const envId = useId()
  const options = distributionOptions(entry)
  const initialDist = preferredAcpRegistryDistribution(entry) ?? 'npx'
  const [distribution, setDistribution] = useState<AcpRegistryDistributionKind>(initialDist)
  const [envText, setEnvText] = useState(() => defaultEnvForDistribution(entry, initialDist))
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useMountedRef()

  const dirty = envText !== defaultEnvForDistribution(entry, distribution)
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  const launchPreview = formatAcpRegistryLaunchPreview(entry, distribution)
  const binary = distribution === 'binary' ? entry.binary : undefined
  const packageName =
    distribution === 'npx' ? entry.npx?.package : distribution === 'uvx' ? entry.uvx?.package : null

  const selectDistribution = (next: AcpRegistryDistributionKind): void => {
    setDistribution(next)
    setEnvText(defaultEnvForDistribution(entry, next))
    setError(null)
  }

  const handleInstall = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (installing) {
      return
    }
    const { env, invalidLines } = parseCustomAcpEnvText(envText)
    if (invalidLines.length > 0) {
      setError(
        t(
          'settings.chat.customAcp.errorEnv',
          'Invalid environment variable line: {{line}}. Use KEY=value.',
          { line: invalidLines[0] }
        )
      )
      return
    }
    setError(null)
    setInstalling(true)
    await installAcpRegistryAgent(target, {
      registryId: entry.id,
      distribution,
      ...(Object.keys(env).length > 0 ? { env } : {})
    })
      .then((result) => onInstalled(result.agent))
      .catch((installError: unknown) => {
        const failed = t('settings.chat.acpRegistry.addFailed', 'Could not add {{name}}.', {
          name: entry.name
        })
        const reason = installError instanceof Error ? installError.message : undefined
        if (mountedRef.current) {
          setError(reason ?? failed)
        } else {
          toast.error(failed, { description: reason })
        }
      })
      .finally(() => {
        setInstalling(false)
      })
  }

  return (
    <>
      <BotAppStepHeader onBack={installing ? undefined : onBack} onClose={onClose} />
      <form onSubmit={handleInstall} className="space-y-4 px-6 pt-1 pb-6">
        <BotAppStepHeading
          logo={<AcpRegistryAgentMark name={entry.name} icon={entry.icon} size="lg" />}
          title={entry.name}
          line={
            <span className="flex flex-col gap-1">
              <span>{entry.description || entry.id}</span>
              <span className="flex flex-wrap items-center gap-1.5">
                <Badge variant="referenceLabel">v{entry.version}</Badge>
                <Badge variant="accountTag">{distributionLabel(distribution, t)}</Badge>
              </span>
            </span>
          }
        />

        {options.length > 1 ? (
          <div className="flex items-center gap-1.5">
            {options.map((kind) => (
              <Button
                key={kind}
                type="button"
                size="pill"
                variant={distribution === kind ? 'default' : 'secondary'}
                disabled={installing}
                onClick={() => selectDistribution(kind)}
              >
                {distributionLabel(kind, t)}
              </Button>
            ))}
          </div>
        ) : null}

        <div className="space-y-2 rounded-lg border border-border bg-card/50 px-3.5 py-3 text-xs">
          <div className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">
              {t('settings.chat.acpRegistry.hostTarget', 'Host')}
            </span>
            <span className="truncate font-mono">
              {binary ? `${hostLabel} (${binary.target})` : hostLabel}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">
              {t('settings.chat.acpRegistry.launchCommand', 'Command')}
            </span>
            <span className="truncate font-mono" title={launchPreview}>
              {launchPreview}
            </span>
          </div>
          {binary ? (
            <div className="flex items-baseline justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                {t('settings.chat.acpRegistry.checksumLabel', 'SHA-256')}
              </span>
              <span className="truncate font-mono">
                {binary.sha256
                  ? `${binary.sha256.slice(0, 14)}…${binary.sha256.slice(-8)}`
                  : t(
                      'settings.chat.acpRegistry.checksumSidecar',
                      'Verified from .sha256 file or GitHub release'
                    )}
              </span>
            </div>
          ) : packageName ? (
            <div className="flex items-baseline justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                {t('settings.chat.acpRegistry.pinnedPackage', 'Package')}
              </span>
              <span className="truncate font-mono" title={packageName}>
                {packageName}
              </span>
            </div>
          ) : null}
        </div>

        <AcpRegistryTrustNotice
          distribution={distribution}
          hasSha256={Boolean(binary?.sha256)}
          hostLabel={hostLabel}
          version={entry.version}
        />

        <div className="space-y-1.5">
          <Label htmlFor={envId}>
            {t('settings.chat.customAcp.envLabel', 'Environment variables (optional)')}
          </Label>
          <Textarea
            id={envId}
            variant="code"
            value={envText}
            disabled={installing}
            onChange={(event) => setEnvText(event.target.value)}
            placeholder={t(
              'settings.chat.customAcp.envPlaceholder',
              'MISTRAL_API_KEY=...\nLOG_LEVEL=info'
            )}
            rows={2}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.chat.acpRegistry.envHint',
              'Optional KEY=value pairs passed on launch. Leave empty if the agent uses its own sign-in.'
            )}
          </p>
        </div>

        {error ? <DialogError>{error}</DialogError> : null}

        <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-4">
          <Button type="button" variant="outline" size="sm" disabled={installing} onClick={onBack}>
            {t('auto.components.ui.dialog-parts.cancel', 'Cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={installing}>
            {installing ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {t('settings.chat.acpRegistry.adding', 'Adding…')}
              </>
            ) : (
              t('settings.chat.customAcp.addButton', 'Add agent')
            )}
          </Button>
        </div>
      </form>
    </>
  )
}
