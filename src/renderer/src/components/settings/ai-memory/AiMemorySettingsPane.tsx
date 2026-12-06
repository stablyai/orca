import { useCallback, useEffect, useState } from 'react'
import { Brain, CheckCircle2, ExternalLink, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import type { AiMemoryBootstrapSnapshot } from '../../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getAiMemoryBootstrapSnapshot,
  getAiMemoryStatus,
  isAiMemoryUnsupportedOnHostError,
  unlinkAiMemoryRepo,
  updateAiMemoryConfig
} from '@/runtime/ai-memory/ai-memory-client'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { AiMemoryProjectLinksCard } from './AiMemoryProjectLinksCard'
import { AiMemoryLinkProjectDialog } from '@/components/ai-memory/AiMemoryLinkProjectDialog'

export function AiMemorySettingsPane({
  target
}: {
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const openAiMemoryPage = useAppStore((state) => state.openAiMemoryPage)
  const [snapshot, setSnapshot] = useState<AiMemoryBootstrapSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [unsupportedHost, setUnsupportedHost] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [linkDialogRepoId, setLinkDialogRepoId] = useState<string | null>(null)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)

  const [serverUrl, setServerUrl] = useState('')
  const [dataDir, setDataDir] = useState('')
  const [binaryPath, setBinaryPath] = useState('')
  const [authToken, setAuthToken] = useState('')
  const [defaultWorkspace, setDefaultWorkspace] = useState('default')

  const syncFormFromSnapshot = useCallback((next: AiMemoryBootstrapSnapshot) => {
    const active = next.config.providers[next.config.activeProviderId]
    setServerUrl(active?.serverUrl ?? '')
    setDataDir(active?.dataDir ?? '')
    setBinaryPath(active?.binaryPath ?? '')
    setAuthToken(active?.authToken ?? '')
    setDefaultWorkspace(active?.defaultWorkspace ?? 'default')
  }, [])

  const loadSnapshot = useCallback(async () => {
    setLoading(true)
    setUnsupportedHost(false)
    try {
      const next = await getAiMemoryBootstrapSnapshot(target)
      setSnapshot(next)
      syncFormFromSnapshot(next)
    } catch (error) {
      if (isAiMemoryUnsupportedOnHostError(error)) {
        setUnsupportedHost(true)
      } else {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    }
    setLoading(false)
  }, [syncFormFromSnapshot, target])

  useEffect(() => {
    void loadSnapshot()
  }, [loadSnapshot])

  const handleSave = async (): Promise<void> => {
    if (!snapshot) {
      return
    }
    setSaving(true)
    try {
      const next = await updateAiMemoryConfig(target, {
        providerId: snapshot.config.activeProviderId,
        providerConfig: {
          serverUrl: serverUrl.trim(),
          dataDir: dataDir.trim(),
          binaryPath: binaryPath.trim(),
          authToken: authToken.trim() || undefined,
          defaultWorkspace: defaultWorkspace.trim() || 'default'
        }
      })
      setSnapshot(next)
      syncFormFromSnapshot(next)
      toast.success(t('settings.aiMemory.saved', 'AI Memory configuration saved.'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setSaving(false)
  }

  const handleTestConnection = async (): Promise<void> => {
    setTesting(true)
    try {
      const status = await getAiMemoryStatus(target)
      setSnapshot((prev) => (prev ? { ...prev, status } : prev))
      if (status.running) {
        toast.success(
          t('settings.aiMemory.connectedToast', 'Connected to {{provider}} ({{count}} projects).', {
            provider: status.providerName,
            count: status.projectCount ?? 0
          })
        )
      } else {
        toast.error(status.error ?? t('settings.aiMemory.unreachable', 'Server is unreachable.'))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setTesting(false)
  }

  const handleProviderChange = async (providerId: string): Promise<void> => {
    try {
      const next = await updateAiMemoryConfig(target, { activeProviderId: providerId })
      setSnapshot(next)
      syncFormFromSnapshot(next)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const handleUnlink = async (repoId: string, repoPath: string): Promise<void> => {
    try {
      const next = await unlinkAiMemoryRepo(target, {
        repoId,
        repoPath,
        removeMarkerFile: false
      })
      setSnapshot(next)
      toast.success(t('settings.aiMemory.unlinked', 'Project unlinked from Orca.'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  if (unsupportedHost) {
    return (
      <div className="rounded-lg border border-border bg-muted/30 p-4 text-xs text-muted-foreground">
        {t(
          'aiMemory.page.unsupportedHostDesc',
          'This remote Orca server does not expose AI Memory RPC methods yet. Update orcad on the remote server and retry.'
        )}
      </div>
    )
  }

  if (loading || !snapshot) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.aiMemory.loading', 'Loading AI Memory configuration...')}
      </div>
    )
  }

  const { status, providers, linkedRepos, projects } = snapshot

  return (
    <div className="space-y-6">
      <SettingsGroup
        id="ai-memory-provider"
        title={t('settings.aiMemory.providerTitle', 'Memory provider')}
        description={t(
          'settings.aiMemory.providerDesc',
          'Pluggable memory backend. Additional providers can be registered alongside AI Memory (Akita).'
        )}
        action={
          <Button type="button" size="sm" variant="outline" onClick={openAiMemoryPage}>
            <Brain className="mr-1.5 size-3.5" />
            {t('settings.aiMemory.openViewer', 'Open Memory Viewer')}
          </Button>
        }
      >
        <div className="divide-y divide-border">
          {providers.map((provider) => {
            const isActive = provider.id === snapshot.config.activeProviderId
            return (
              <div
                key={provider.id}
                data-settings-row=""
                className="flex items-center justify-between gap-4 py-3.5"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{provider.name}</span>
                    {isActive ? (
                      <Badge variant="secondary">{t('settings.aiMemory.active', 'Active')}</Badge>
                    ) : null}
                    {isActive && status.version ? (
                      <span className="font-mono text-2xs text-muted-foreground">
                        {status.version}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-2xs text-muted-foreground">{provider.description}</p>
                </div>
                {!isActive ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleProviderChange(provider.id)}
                  >
                    {t('settings.aiMemory.select', 'Select')}
                  </Button>
                ) : (
                  <Badge variant="outline">
                    <span className="inline-flex items-center gap-1">
                      {status.running ? (
                        <CheckCircle2 className="size-3" />
                      ) : (
                        <XCircle className="size-3 text-muted-foreground" />
                      )}
                      {status.running
                        ? t('settings.aiMemory.connected', 'Connected')
                        : t('settings.aiMemory.offline', 'Offline')}
                    </span>
                  </Badge>
                )}
              </div>
            )
          })}
        </div>
      </SettingsGroup>

      <SettingsGroup
        id="ai-memory-connection"
        title={t('settings.aiMemory.connectionTitle', 'Server & binary')}
        description={t(
          'settings.aiMemory.connectionDesc',
          'Connection details for the active provider. Auto-detected from your local installation when available.'
        )}
        action={
          <div className="flex items-center gap-2">
            {status.webUiUrl && target.kind === 'local' ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void openAppHttpLink(status.webUiUrl!)}
              >
                <ExternalLink className="mr-1.5 size-3.5" />
                {t('settings.aiMemory.openWebUi', 'Web UI')}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={testing}
              onClick={() => void handleTestConnection()}
            >
              {testing ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 size-3.5" />
              )}
              {t('settings.aiMemory.testConnection', 'Test connection')}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 py-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ai-memory-server-url">
                {t('settings.aiMemory.serverUrl', 'Server URL')}
              </Label>
              <Input
                id="ai-memory-server-url"
                variant="code"
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder={t('settings.aiMemory.serverUrlPlaceholder', 'Local server URL')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-memory-default-workspace">
                {t('settings.aiMemory.defaultWorkspace', 'Default workspace')}
              </Label>
              <Input
                id="ai-memory-default-workspace"
                variant="code"
                value={defaultWorkspace}
                onChange={(event) => setDefaultWorkspace(event.target.value)}
                placeholder={t('settings.aiMemory.workspacePlaceholder', 'Workspace name')}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-data-dir">
              {t('settings.aiMemory.dataDir', 'Data directory')}
            </Label>
            <Input
              id="ai-memory-data-dir"
              variant="code"
              value={dataDir}
              onChange={(event) => setDataDir(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-binary-path">
              {t('settings.aiMemory.binaryPath', 'CLI binary path')}
            </Label>
            <Input
              id="ai-memory-binary-path"
              variant="code"
              value={binaryPath}
              onChange={(event) => setBinaryPath(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-auth-token">
              {t('settings.aiMemory.authToken', 'Auth token (optional)')}
            </Label>
            <Input
              id="ai-memory-auth-token"
              variant="code"
              type="password"
              value={authToken}
              onChange={(event) => setAuthToken(event.target.value)}
              placeholder={t(
                'settings.aiMemory.authTokenPlaceholder',
                'Bearer token if auth is enabled'
              )}
            />
          </div>

          {status.error ? (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-2xs text-muted-foreground">
              {status.error}
            </p>
          ) : null}

          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : null}
              {t('settings.aiMemory.save', 'Save configuration')}
            </Button>
          </div>
        </div>
      </SettingsGroup>

      <AiMemoryProjectLinksCard
        linkedRepos={linkedRepos}
        onOpenLink={(repoId) => {
          setLinkDialogRepoId(repoId)
          setLinkDialogOpen(true)
        }}
        onUnlink={(repoId, repoPath) => void handleUnlink(repoId, repoPath)}
      />

      <AiMemoryLinkProjectDialog
        target={target}
        open={linkDialogOpen}
        onOpenChange={setLinkDialogOpen}
        repos={linkedRepos}
        projects={projects}
        defaultWorkspace={defaultWorkspace}
        initialRepoId={linkDialogRepoId}
        onLinked={loadSnapshot}
      />
    </div>
  )
}
