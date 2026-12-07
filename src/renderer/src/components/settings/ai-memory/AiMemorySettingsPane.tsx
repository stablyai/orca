import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryStatus
} from '../../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getAiMemoryBootstrapSnapshot,
  getAiMemoryStatus,
  isAiMemoryUnsupportedOnHostError,
  unlinkAiMemoryRepo,
  updateAiMemoryConfig
} from '@/runtime/ai-memory/ai-memory-client'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  AiMemoryConnectionResult,
  type AiMemoryConnectionTestResult
} from './AiMemoryConnectionResult'
import { AiMemoryProviderCard } from './AiMemoryProviderCard'
import { AiMemoryProjectLinksCard } from './AiMemoryProjectLinksCard'
import { AiMemoryLinkProjectDialog } from '@/components/ai-memory/AiMemoryLinkProjectDialog'
import { AiMemorySetupActions } from '@/components/ai-memory/AiMemorySetupActions'
import { invalidateAiMemoryAvailability } from '@/components/right-sidebar/ai-memory/use-ai-memory-availability'

export function AiMemorySettingsPane({
  target
}: {
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const openAiMemoryPage = useAppStore((state) => state.openAiMemoryPage)
  const [snapshot, setSnapshot] = useState<AiMemoryBootstrapSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [unsupportedHost, setUnsupportedHost] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<AiMemoryConnectionTestResult | null>(null)
  const [linkDialogRepoId, setLinkDialogRepoId] = useState<string | null>(null)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)

  const [serverUrl, setServerUrl] = useState('')
  const [dataDir, setDataDir] = useState('')
  const [binaryPath, setBinaryPath] = useState('')
  const [authToken, setAuthToken] = useState('')
  const [authTokenDirty, setAuthTokenDirty] = useState(false)
  const [defaultWorkspace, setDefaultWorkspace] = useState('default')

  const syncFormFromSnapshot = useCallback((next: AiMemoryBootstrapSnapshot) => {
    const active = next.config.providers[next.config.activeProviderId]
    setServerUrl(active?.serverUrl ?? '')
    setDataDir(active?.dataDir ?? '')
    setBinaryPath(active?.binaryPath ?? '')
    setAuthToken(active?.authToken ?? '')
    setAuthTokenDirty(false)
    setDefaultWorkspace(active?.defaultWorkspace ?? 'default')
  }, [])

  const loadSnapshot = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    setUnsupportedHost(false)
    setTestResult(null)
    try {
      const next = await getAiMemoryBootstrapSnapshot(target)
      setSnapshot(next)
      syncFormFromSnapshot(next)
    } catch (error) {
      if (isAiMemoryUnsupportedOnHostError(error)) {
        setUnsupportedHost(true)
      } else {
        const message = error instanceof Error ? error.message : String(error)
        setLoadError(message)
        toast.error(message)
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
          ...(authTokenDirty ? { authToken: authToken.trim() } : {}),
          defaultWorkspace: defaultWorkspace.trim() || 'default'
        }
      })
      setSnapshot(next)
      syncFormFromSnapshot(next)
      setTestResult(null)
      invalidateAiMemoryAvailability(target)
      toast.success(t('settings.aiMemory.saved', 'AI Memory configuration saved.'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setSaving(false)
  }

  const handleTestConnection = async (): Promise<void> => {
    setTesting(true)
    const startedAt = Date.now()
    const testedAt = new Date().toLocaleTimeString(intlLocale)
    try {
      const status = await getAiMemoryStatus(target, {
        serverUrl: serverUrl.trim(),
        dataDir: dataDir.trim(),
        binaryPath: binaryPath.trim(),
        authToken: authToken.trim(),
        defaultWorkspace: defaultWorkspace.trim() || 'default'
      })
      const latencyMs = Math.max(1, Date.now() - startedAt)
      setTestResult({ status, latencyMs, testedAt })
      setSnapshot((prev) => (prev ? { ...prev, status } : prev))
      invalidateAiMemoryAvailability(target)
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
      const message = error instanceof Error ? error.message : String(error)
      const fallbackStatus: AiMemoryStatus = snapshot?.status ?? {
        providerId: snapshot?.config.activeProviderId ?? 'akita-ai-memory',
        providerName: 'AI Memory',
        installed: false,
        running: false,
        serverUrl: serverUrl.trim()
      }
      setTestResult({
        status: { ...fallbackStatus, running: false, error: message },
        latencyMs: Math.max(1, Date.now() - startedAt),
        testedAt,
        errorMessage: message
      })
      toast.error(message)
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

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.aiMemory.loading', 'Loading AI Memory configuration...')}
      </div>
    )
  }

  if (!snapshot) {
    return (
      <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4 text-xs text-muted-foreground">
        <p>
          {loadError ??
            t('settings.aiMemory.loadFailed', 'Failed to load AI Memory configuration.')}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => void loadSnapshot()}>
          <RefreshCw className="mr-1.5 size-3.5" />
          {t('common.retry', 'Retry')}
        </Button>
      </div>
    )
  }

  const { status, providers, linkedRepos, projects } = snapshot

  return (
    <div className="space-y-6">
      <AiMemoryProviderCard
        providers={providers}
        activeProviderId={snapshot.config.activeProviderId}
        status={status}
        onSelectProvider={(providerId) => void handleProviderChange(providerId)}
        onOpenViewer={openAiMemoryPage}
      />

      <SettingsGroup
        id="ai-memory-setup"
        title={t('settings.aiMemory.setupTitle', 'Installation & setup')}
        description={
          !status.installed
            ? t(
                'settings.aiMemory.setupDescNotInstalled',
                'AI Memory CLI was not found on this host. Install the official binary and run automatic setup directly from Orca.'
              )
            : !status.running
              ? t(
                  'settings.aiMemory.setupDescOffline',
                  'AI Memory is installed, but the server is not running. Run setup to configure and start the background service.'
                )
              : t(
                  'settings.aiMemory.setupDescReady',
                  'Re-run automatic setup to wire newly installed agents, or update the AI Memory binary to the latest release.'
                )
        }
      >
        <div className="py-4">
          <AiMemorySetupActions
            target={target}
            status={status}
            onCompleted={(next) => {
              setSnapshot(next)
              syncFormFromSnapshot(next)
              setTestResult(null)
            }}
          />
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
              onChange={(event) => {
                setAuthToken(event.target.value)
                setAuthTokenDirty(true)
              }}
              placeholder={t(
                'settings.aiMemory.authTokenPlaceholder',
                'Bearer token if auth is enabled'
              )}
            />
          </div>

          <AiMemoryConnectionResult result={testResult} fallbackError={status.error} />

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
