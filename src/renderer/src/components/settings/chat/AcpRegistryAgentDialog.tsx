import { useEffect, useRef, useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import type {
  AcpRegistryCatalogEntry,
  AcpRegistryCatalogResult
} from '#shared/acp/acp-registry-types'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { AppsCatalogFrame } from '@/components/bots/apps/AppsCatalogFrame'
import { AppsAddedButton } from '@/components/bots/apps/BotAppsAdded'
import { BotAppsChips } from '@/components/bots/apps/BotAppsChips'
import { BotAppStepHeader } from '@/components/bots/apps/BotAppStepParts'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import {
  isAcpRegistryMethodUnsupported,
  readAcpRegistryCatalog
} from '@/runtime/native-chat/agent-catalogs/acp-registry-client'
import { AcpRegistryAgentMark } from './AcpRegistryAgentMark'
import {
  ACP_REGISTRY_FILTER_CATEGORIES,
  AcpRegistryCatalogList,
  acpRegistryCategoryName,
  type AcpRegistryCatalogView
} from './AcpRegistryCatalogList'
import { AcpRegistryInstallStep } from './AcpRegistryInstallStep'
import { CustomAcpAgentForm } from './CustomAcpAgentDialog'
import { CustomCliAgentForm } from './CustomCliAgentDialog'

type Step =
  | { kind: 'install'; entry: AcpRegistryCatalogEntry }
  | { kind: 'custom'; mode: 'acp' | 'cli' }

const EMPTY_CLI_AGENTS: readonly CustomCliAgentConfig[] = []

type CatalogLoadState =
  | { status: 'loading' }
  | { status: 'ready'; catalog: AcpRegistryCatalogResult }
  | { status: 'error'; message: string }

function AcpRegistryCustomStep({
  title,
  mode,
  allCustomIds,
  target,
  onModeChange,
  onSaveAgent,
  onSaveCliAgent,
  onBack,
  onClose
}: {
  title: string
  mode: 'acp' | 'cli'
  allCustomIds: readonly string[]
  target: RuntimeClientTarget
  onModeChange: (mode: 'acp' | 'cli') => void
  onSaveAgent: (agent: CustomAcpAgentConfig) => Promise<void> | void
  onSaveCliAgent?: (agent: CustomCliAgentConfig) => Promise<void> | void
  onBack: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="scrollbar-sleek max-h-[calc(100vh-4rem)] overflow-y-auto">
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <BotAppStepHeader onBack={onBack} onClose={onClose} />
      {onSaveCliAgent ? (
        <div className="flex items-center gap-1.5 px-6 pb-2">
          <Button
            type="button"
            size="pill"
            variant={mode === 'acp' ? 'default' : 'secondary'}
            onClick={() => onModeChange('acp')}
          >
            {t('settings.chat.acpRegistry.modeAcp', 'Chat UI (ACP)')}
          </Button>
          <Button
            type="button"
            size="pill"
            variant={mode === 'cli' ? 'default' : 'secondary'}
            onClick={() => onModeChange('cli')}
          >
            {t('settings.chat.acpRegistry.modeCli', 'Terminal (CLI)')}
          </Button>
        </div>
      ) : null}
      {mode === 'cli' && onSaveCliAgent ? (
        <CustomCliAgentForm
          existingIds={allCustomIds}
          onSave={onSaveCliAgent}
          onClose={onClose}
          onCancel={onBack}
          embedded
        />
      ) : (
        <CustomAcpAgentForm
          existingIds={allCustomIds}
          target={target}
          onSave={onSaveAgent}
          onClose={onClose}
          onCancel={onBack}
          embedded
        />
      )}
    </div>
  )
}

function AcpRegistryCatalogStatus({
  loadState,
  view,
  query,
  entries,
  configuredAgents,
  noMatch,
  onSelectEntry,
  onCustom,
  onManage
}: {
  loadState: { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' }
  view: AcpRegistryCatalogView
  query: string
  entries: readonly AcpRegistryCatalogEntry[]
  configuredAgents: readonly CustomAcpAgentConfig[]
  noMatch: React.ReactNode
  onSelectEntry: (entry: AcpRegistryCatalogEntry) => void
  onCustom: () => void
  onManage: (agent: CustomAcpAgentConfig) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (loadState.status === 'loading') {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.chat.acpRegistry.loading', 'Loading Official ACP Registry…')}
      </div>
    )
  }
  if (loadState.status === 'error') {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-14 text-center text-sm text-muted-foreground">
        <p className="max-w-md">{loadState.message}</p>
        <Button variant="outline" size="sm" onClick={onCustom}>
          <Plus />
          {t('settings.chat.acpRegistry.customTitle', 'Custom agent')}
        </Button>
      </div>
    )
  }
  return (
    <AcpRegistryCatalogList
      view={view}
      query={query}
      entries={entries}
      configuredAgents={configuredAgents}
      onSelectEntry={onSelectEntry}
      onCustom={onCustom}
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
  const [loadState, setLoadState] = useState<CatalogLoadState>(() =>
    initialCatalog ? { status: 'ready', catalog: initialCatalog } : { status: 'loading' }
  )
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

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
  }, [target, hostLabel, initialCatalog, t])

  const pickView = (next: AcpRegistryCatalogView): void => {
    listRef.current?.scrollTo({ top: 0 })
    setView(next)
    setQuery('')
  }

  const title = onSaveCliAgent
    ? t('settings.chat.acpRegistry.unifiedTitle', 'Add an agent')
    : t('settings.chat.acpRegistry.title', 'Add an ACP agent')
  const entries = loadState.status === 'ready' ? loadState.catalog.agents : []
  const availableCategories = ACP_REGISTRY_FILTER_CATEGORIES.filter((category) => {
    if (category === 'builtin') {
      return entries.some((entry) => Boolean(entry.builtInAgent))
    }
    return entries.some(
      (entry) =>
        !entry.builtInAgent &&
        ((category === 'binary' && Boolean(entry.binary)) ||
          (category === 'npx' && Boolean(entry.npx)) ||
          (category === 'uvx' && Boolean(entry.uvx)))
    )
  })
  const allCustomIds = [
    ...configuredAgents.map((item) => item.id),
    ...configuredCliAgents.map((item) => item.id)
  ]

  const noMatch = (
    <div className="flex flex-col items-center gap-3.5 px-3 pt-12 pb-3 text-center text-sm text-muted-foreground">
      {t('settings.chat.acpRegistry.noMatch', 'No ACP agent matches “{{query}}”.', {
        query: query.trim()
      })}
      <Button variant="outline" size="sm" onClick={() => setStep({ kind: 'custom', mode: 'acp' })}>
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
      className="flex h-175 max-h-[calc(100vh-4rem)] flex-col overflow-hidden sm:max-w-[min(57.5rem,calc(100vw-4rem))] data-[step=true]:h-auto data-[step=true]:sm:max-w-120 data-[form=true]:sm:max-w-lg"
    >
      {step?.kind === 'custom' ? (
        <AcpRegistryCustomStep
          title={title}
          mode={step.mode}
          allCustomIds={allCustomIds}
          target={target}
          onModeChange={(mode) => setStep({ kind: 'custom', mode })}
          onSaveAgent={onSaveAgent}
          onSaveCliAgent={onSaveCliAgent}
          onBack={() => setStep(null)}
          onClose={onClose}
        />
      ) : step?.kind === 'install' ? (
        <div className="scrollbar-sleek max-h-[calc(100vh-4rem)] overflow-y-auto">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <AcpRegistryInstallStep
            key={step.entry.id}
            entry={step.entry}
            target={target}
            hostLabel={hostLabel}
            onBack={() => setStep(null)}
            onClose={onClose}
            onInstalled={async (agent) => {
              await onSaveAgent(agent)
              onClose()
            }}
          />
        </div>
      ) : (
        <AppsCatalogFrame
          title={title}
          added={
            <AppsAddedButton
              faces={configuredAgents.map((agent) => ({
                key: agent.id,
                logo: (
                  <AcpRegistryAgentMark name={agent.name} icon={agent.registry?.icon} size="sm" />
                )
              }))}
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
              onClick={() => setStep({ kind: 'custom', mode: 'acp' })}
            >
              <Plus />
              <span className="truncate">
                {t('settings.chat.acpRegistry.customTitle', 'Custom agent')}
              </span>
            </Button>
          }
          chips={
            <BotAppsChips
              view={view}
              onView={pickView}
              categories={availableCategories}
              categoryName={(category) => acpRegistryCategoryName(category, t)}
              composio={false}
            />
          }
          listRef={listRef}
        >
          <AcpRegistryCatalogStatus
            loadState={loadState}
            view={view}
            query={query}
            entries={entries}
            configuredAgents={configuredAgents}
            noMatch={noMatch}
            onSelectEntry={(entry) => setStep({ kind: 'install', entry })}
            onCustom={() => setStep({ kind: 'custom', mode: 'acp' })}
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
