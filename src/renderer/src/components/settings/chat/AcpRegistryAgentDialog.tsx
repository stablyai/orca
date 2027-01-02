import { useEffect, useRef, useState } from 'react'
import { Loader2, Plus, RefreshCw } from 'lucide-react'
import type {
  AcpRegistryCatalogEntry,
  AcpRegistryCatalogResult
} from '#shared/acp/acp-registry-types'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { AppsCatalogFrame } from '@/components/bots/apps/AppsCatalogFrame'
import { AppsAddedButton } from '@/components/bots/apps/BotAppsAdded'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  isAcpRegistryMethodUnsupported,
  readAcpRegistryCatalog
} from '@/runtime/native-chat/agent-catalogs/acp-registry-client'
import { AcpRegistryAgentMark } from './AcpRegistryAgentMark'
import { AcpRegistryCatalogList, type AcpRegistryCatalogView } from './AcpRegistryCatalogList'
import { AcpRegistryCustomStep } from './AcpRegistryCustomStep'
import { AcpRegistryInstallStep } from './AcpRegistryInstallStep'
import { CustomAgentDirtyContext } from './CustomAgentFormParts'

type Step =
  | { kind: 'install'; entry: AcpRegistryCatalogEntry }
  | { kind: 'custom'; mode: 'acp' | 'cli' }

const EMPTY_CLI_AGENTS: readonly CustomCliAgentConfig[] = []

type CatalogLoadState =
  | { status: 'loading' }
  | { status: 'ready'; catalog: AcpRegistryCatalogResult }
  | { status: 'error'; message: string }

function useAcpRegistryCatalogState(
  target: RuntimeClientTarget,
  hostLabel: string,
  initialCatalog?: AcpRegistryCatalogResult
): { loadState: CatalogLoadState; retry: () => void } {
  const t = useTranslate()
  const [loadState, setLoadState] = useState<CatalogLoadState>(() =>
    initialCatalog ? { status: 'ready', catalog: initialCatalog } : { status: 'loading' }
  )
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (initialCatalog) {
      return
    }
    let cancelled = false
    void readAcpRegistryCatalog(target).then(
      (catalog) => {
        if (!cancelled) {
          setLoadState({ status: 'ready', catalog })
        }
      },
      (error: unknown) => {
        if (cancelled) {
          return
        }
        const message = isAcpRegistryMethodUnsupported(error)
          ? t(
              'settings.chat.acpRegistry.hostUnsupported',
              'Update {{host}} to browse the Official ACP Registry. You can still add a custom agent manually.',
              { host: hostLabel }
            )
          : error instanceof Error
            ? error.message
            : t('settings.chat.acpRegistry.loadFailed', 'Could not load the Official ACP Registry.')
        setLoadState({ status: 'error', message })
      }
    )
    return () => {
      cancelled = true
    }
  }, [target, hostLabel, initialCatalog, t, attempt])

  return {
    loadState,
    retry: () => {
      setLoadState({ status: 'loading' })
      setAttempt((count) => count + 1)
    }
  }
}

function AcpRegistryFilterChips({
  view,
  hasBuiltIn,
  onView
}: {
  view: AcpRegistryCatalogView
  hasBuiltIn: boolean
  onView: (next: AcpRegistryCatalogView) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!hasBuiltIn) {
    return null
  }
  return (
    <div
      role="group"
      aria-label={t('settings.chat.acpRegistry.filterLabel', 'Filter by category')}
      className="flex items-center gap-1.5 pb-1"
    >
      <Button
        type="button"
        size="pill"
        variant={view === 'all' ? 'default' : 'secondary'}
        aria-pressed={view === 'all'}
        onClick={() => onView('all')}
      >
        {t('settings.chat.acpRegistry.chipAll', 'All')}
      </Button>
      <Button
        type="button"
        size="pill"
        variant={view === 'builtin' ? 'default' : 'secondary'}
        aria-pressed={view === 'builtin'}
        onClick={() => onView('builtin')}
      >
        {t('settings.chat.acpRegistry.chipBuiltIn', 'Built in')}
      </Button>
    </div>
  )
}

function AcpRegistryCatalogStatus({
  loadState,
  view,
  query,
  entries,
  configuredAgents,
  acpAtLimit,
  canAddCustom,
  noMatch,
  onRetry,
  onSelectEntry,
  onCustom,
  onManage
}: {
  loadState: { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' }
  view: AcpRegistryCatalogView
  query: string
  entries: readonly AcpRegistryCatalogEntry[]
  configuredAgents: readonly CustomAcpAgentConfig[]
  acpAtLimit: boolean
  canAddCustom: boolean
  noMatch: React.ReactNode
  onRetry: () => void
  onSelectEntry: (entry: AcpRegistryCatalogEntry) => void
  onCustom: () => void
  onManage: (agent: CustomAcpAgentConfig) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Added agents come from settings, so they show without the registry.
  if (view !== 'mine' && loadState.status === 'loading') {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.chat.acpRegistry.loading', 'Loading Official ACP Registry…')}
      </div>
    )
  }
  if (view !== 'mine' && loadState.status === 'error') {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-14 text-center text-sm text-muted-foreground">
        <p className="max-w-md">{loadState.message}</p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw />
            {t('settings.mcpServers.retry', 'Retry')}
          </Button>
          <Button variant="outline" size="sm" disabled={!canAddCustom} onClick={onCustom}>
            <Plus />
            {t('settings.chat.acpRegistry.customTitle', 'Custom agent')}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <AcpRegistryCatalogList
      view={view}
      query={query}
      entries={entries}
      configuredAgents={configuredAgents}
      acpAtLimit={acpAtLimit}
      onSelectEntry={onSelectEntry}
      onManage={onManage}
      noMatch={noMatch}
    />
  )
}

function AcpRegistryDialogBody({
  target,
  hostLabel,
  configuredAgents,
  configuredCliAgents = EMPTY_CLI_AGENTS,
  acpAtLimit = false,
  cliAtLimit = false,
  initialCatalog,
  initialStep = null,
  onSaveAgent,
  onSaveCliAgent,
  onManageAgent,
  onClose
}: {
  target: RuntimeClientTarget
  hostLabel: string
  configuredAgents: readonly CustomAcpAgentConfig[]
  configuredCliAgents?: readonly CustomCliAgentConfig[]
  acpAtLimit?: boolean
  cliAtLimit?: boolean
  initialCatalog?: AcpRegistryCatalogResult
  initialStep?: Step | null
  onSaveAgent: (agent: CustomAcpAgentConfig) => Promise<void>
  onSaveCliAgent?: (agent: CustomCliAgentConfig) => Promise<void>
  onManageAgent: (agent: CustomAcpAgentConfig) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [step, setStep] = useState<Step | null>(initialStep)
  const [view, setView] = useState<AcpRegistryCatalogView>('all')
  const [query, setQuery] = useState('')
  const [stepDirty, setStepDirty] = useState(false)
  const { loadState, retry } = useAcpRegistryCatalogState(target, hostLabel, initialCatalog)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const pickView = (next: AcpRegistryCatalogView): void => {
    listRef.current?.scrollTo({ top: 0 })
    setView(next)
    setQuery('')
  }

  const title = onSaveCliAgent
    ? t('settings.chat.acpRegistry.unifiedTitle', 'Add an agent')
    : t('settings.chat.acpRegistry.title', 'Add an ACP agent')
  const entries = loadState.status === 'ready' ? loadState.catalog.agents : []
  const hasBuiltIn = entries.some((entry) => Boolean(entry.builtInAgent))
  const allCustomIds = [
    ...configuredAgents.map((item) => item.id),
    ...configuredCliAgents.map((item) => item.id)
  ]
  const canAddCustom = !acpAtLimit || (Boolean(onSaveCliAgent) && !cliAtLimit)
  const openCustomStep = (): void => {
    const mode = acpAtLimit && onSaveCliAgent && !cliAtLimit ? 'cli' : 'acp'
    setStep({ kind: 'custom', mode })
  }

  const noMatch = (
    <div className="flex flex-col items-center gap-3.5 px-3 pt-12 pb-3 text-center text-sm text-muted-foreground">
      {t('settings.chat.acpRegistry.noMatch', 'No ACP agent matches “{{query}}”.', {
        query: query.trim()
      })}
      <Button variant="outline" size="sm" disabled={!canAddCustom} onClick={openCustomStep}>
        <Plus />
        {t('settings.chat.acpRegistry.customTitle', 'Custom agent')}
      </Button>
    </div>
  )

  return (
    <DialogContent
      size="flush"
      surface="security"
      showCloseButton={false}
      aria-describedby={undefined}
      data-step={step !== null}
      data-form={step?.kind === 'custom'}
      onPointerDownOutside={preventOutsideDismissWhenDirty(() => step !== null && stepDirty)}
      onInteractOutside={preventOutsideDismissWhenDirty(() => step !== null && stepDirty)}
      className="flex h-175 max-h-[calc(100vh-4rem)] flex-col overflow-hidden sm:max-w-[min(57.5rem,calc(100vw-4rem))] data-[step=true]:h-auto data-[step=true]:sm:max-w-120 data-[form=true]:sm:max-w-lg"
    >
      {step?.kind === 'custom' ? (
        <CustomAgentDirtyContext.Provider value={setStepDirty}>
          <AcpRegistryCustomStep
            mode={step.mode}
            allCustomIds={allCustomIds}
            target={target}
            acpAtLimit={acpAtLimit}
            cliAtLimit={cliAtLimit}
            onModeChange={(mode) => setStep({ kind: 'custom', mode })}
            onSaveAgent={onSaveAgent}
            onSaveCliAgent={onSaveCliAgent}
            onBack={() => {
              setStepDirty(false)
              setStep(null)
            }}
            onClose={onClose}
          />
        </CustomAgentDirtyContext.Provider>
      ) : step?.kind === 'install' ? (
        <div className="scrollbar-sleek max-h-[calc(100vh-4rem)] overflow-y-auto">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <AcpRegistryInstallStep
            key={step.entry.id}
            entry={step.entry}
            target={target}
            hostLabel={hostLabel}
            onDirtyChange={setStepDirty}
            onBack={() => setStep(null)}
            onClose={onClose}
            onInstalled={async (agent) => {
              await onSaveAgent(agent)
              if (mountedRef.current) {
                onClose()
              }
            }}
          />
        </div>
      ) : (
        <AppsCatalogFrame
          title={title}
          added={
            <AppsAddedButton
              faces={configuredAgents.map((agent) => {
                const icon = customAcpAgentIcon(agent)
                return {
                  key: agent.id,
                  logo: (
                    <AcpRegistryAgentMark
                      name={agent.name}
                      icon={icon?.url}
                      monochrome={icon?.monochrome ?? true}
                      size="sm"
                    />
                  )
                }
              })}
              pressed={view === 'mine'}
              onToggle={() => pickView(view === 'mine' ? 'all' : 'mine')}
            />
          }
          onClose={onClose}
          query={query}
          onQuery={setQuery}
          searchLabel={t('settings.chat.acpRegistry.search', 'Search Official ACP Registry')}
          searchRef={searchRef}
          custom={
            <Button
              variant="outline"
              className="h-9.5 max-w-1/2"
              disabled={!canAddCustom}
              onClick={openCustomStep}
            >
              <Plus />
              <span className="truncate">
                {t('settings.chat.acpRegistry.customTitle', 'Custom agent')}
              </span>
            </Button>
          }
          chips={<AcpRegistryFilterChips view={view} hasBuiltIn={hasBuiltIn} onView={pickView} />}
          listRef={listRef}
        >
          <AcpRegistryCatalogStatus
            loadState={loadState}
            view={view}
            query={query}
            entries={entries}
            configuredAgents={configuredAgents}
            acpAtLimit={acpAtLimit}
            canAddCustom={canAddCustom}
            noMatch={noMatch}
            onRetry={retry}
            onSelectEntry={(entry) => setStep({ kind: 'install', entry })}
            onCustom={openCustomStep}
            onManage={(agent) => {
              onClose()
              onManageAgent(agent)
            }}
          />
        </AppsCatalogFrame>
      )}
    </DialogContent>
  )
}

export function AcpRegistryAgentDialog({
  open,
  onOpenChange,
  target,
  hostLabel,
  configuredAgents,
  configuredCliAgents,
  acpAtLimit,
  cliAtLimit,
  initialCatalog,
  initialStep,
  onSaveAgent,
  onSaveCliAgent,
  onManageAgent
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: RuntimeClientTarget
  hostLabel: string
  configuredAgents: readonly CustomAcpAgentConfig[]
  configuredCliAgents?: readonly CustomCliAgentConfig[]
  acpAtLimit?: boolean
  cliAtLimit?: boolean
  initialCatalog?: AcpRegistryCatalogResult
  initialStep?: Step | null
  onSaveAgent: (agent: CustomAcpAgentConfig) => Promise<void>
  onSaveCliAgent?: (agent: CustomCliAgentConfig) => Promise<void>
  onManageAgent: (agent: CustomAcpAgentConfig) => void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <AcpRegistryDialogBody
          target={target}
          hostLabel={hostLabel}
          configuredAgents={configuredAgents}
          configuredCliAgents={configuredCliAgents}
          acpAtLimit={acpAtLimit}
          cliAtLimit={cliAtLimit}
          initialCatalog={initialCatalog}
          initialStep={initialStep}
          onSaveAgent={onSaveAgent}
          onSaveCliAgent={onSaveCliAgent}
          onManageAgent={onManageAgent}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  )
}
