// Add an MCP server: the catalog bots use for apps, filtered by the same chips, then the step an Add
// opens (a site to pick, Custom server). A server that needs a sign-in goes on to its browser sign-in.
import React, { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { AppsCatalogFrame } from '@/components/bots/apps/AppsCatalogFrame'
import { AppsAddedButton } from '@/components/bots/apps/BotAppsAdded'
import { BotAppsChips } from '@/components/bots/apps/BotAppsChips'
import { BotAppBrandLogo } from '@/components/bots/apps/BotAppBrandLogo'
import { BotToolLogo } from '@/components/bots/apps/BotToolLogo'
import { BotAppOutcome, BotAppStepHeader } from '@/components/bots/apps/BotAppStepParts'
import { BotAppUrlVariableForm } from '@/components/bots/apps/BotAppUrlVariableForm'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotToolServer } from '../../../../../shared/bot-tools'
import {
  MCP_SERVER_CATALOG,
  catalogInstallName,
  MCP_SERVER_CATALOG_CATEGORIES,
  type McpServerCatalogEntry
} from '../../../../../shared/mcp-servers/mcp-server-catalog'
import { addMcpServer, type McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'
import type { McpServerWorkspaces } from '../../../../../shared/mcp-servers/mcp-servers'
import {
  McpServersCatalog,
  mcpCatalogLine,
  mcpCategoryName,
  type McpCatalogView
} from './McpServersCatalog'
import { McpCustomServerStep } from './McpCustomServerStep'
import { mcpServerNeedsSignIn, mcpServerTitle } from './mcp-server-words'
import { showMcpServerChangeToast } from './mcp-server-change-toast'
import type { McpSignInServer } from './McpServerSignInDialog'

type Step =
  | { kind: 'custom'; initial?: BotToolServer; headerPrefixes?: Record<string, string> }
  | { kind: 'variable'; entry: McpServerCatalogEntry }
  | { kind: 'adding'; entry: McpServerCatalogEntry }

/**
 * The entry as Custom server starts it: its address, and an empty row for the header its token goes
 * in. The value's fixed start (`Bearer `) is added on save, so a pasted bare token works.
 */
function customStart(entry: McpServerCatalogEntry): Step {
  const headers = entry.headers ?? []
  return {
    kind: 'custom',
    initial: {
      name: entry.id,
      url: entry.url,
      headers: Object.fromEntries(headers.map((row) => [row.key, '']))
    },
    headerPrefixes: Object.fromEntries(headers.map((row) => [row.key, row.value]))
  }
}

function Catalog({
  servers,
  onAdd,
  onCustom,
  onManage,
  onClose
}: {
  servers: readonly McpServerView[]
  onAdd: (entry: McpServerCatalogEntry) => void
  onCustom: () => void
  onManage: (server: McpServerView) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [view, setView] = useState<McpCatalogView>('all')
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const pick = (next: McpCatalogView): void => {
    listRef.current?.scrollTo({ top: 0 })
    setView(next)
    setQuery('')
  }
  const categories = MCP_SERVER_CATALOG_CATEGORIES.filter((category) =>
    MCP_SERVER_CATALOG.some((entry) => entry.category === category)
  )
  const noMatch = (
    <div className="flex flex-col items-center gap-3.5 px-3 pt-12 pb-3 text-center text-sm text-muted-foreground">
      {t('settings.mcpServers.catalog.noMatch', 'No server matches “{{query}}”.', {
        query: query.trim()
      })}
      <Button variant="outline" size="sm" onClick={onCustom}>
        <Plus />
        {t('settings.mcpServers.custom.title', 'Custom server')}
      </Button>
    </div>
  )
  return (
    <AppsCatalogFrame
      title={t('settings.mcpServers.add.title', 'Add an MCP server')}
      added={
        <AppsAddedButton
          faces={servers.map((server) => ({
            key: server.id,
            logo: <BotToolLogo name={server.name} detail={server.detail} size="sm" />
          }))}
          pressed={view === 'mine'}
          onToggle={() => pick(view === 'mine' ? 'all' : 'mine')}
        />
      }
      onClose={onClose}
      query={query}
      onQuery={setQuery}
      searchLabel={t('settings.mcpServers.catalog.search', 'Search servers')}
      searchRef={searchRef}
      custom={
        <Button variant="outline" className="h-9.5 max-w-1/2" onClick={onCustom}>
          <Plus />
          <span className="truncate">{t('settings.mcpServers.custom.title', 'Custom server')}</span>
        </Button>
      }
      chips={
        <BotAppsChips
          view={view}
          onView={pick}
          categories={categories}
          categoryName={(category) => mcpCategoryName(category, t)}
          composio={false}
        />
      }
      listRef={listRef}
    >
      <McpServersCatalog
        view={view}
        query={query}
        entries={MCP_SERVER_CATALOG}
        servers={servers}
        onAdd={onAdd}
        onCustom={onCustom}
        onManage={onManage}
        noMatch={noMatch}
      />
    </AppsCatalogFrame>
  )
}

export function McpServersAddDialog({
  target,
  servers,
  open,
  onOpenChange,
  onSignIn,
  onManage,
  workspaces
}: {
  target: RuntimeClientTarget
  servers: readonly McpServerView[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onSignIn: (server: McpSignInServer) => void
  onManage: (server: McpServerView) => void
  /** Where an added server is on from the start (a repo's "Add a server for this repo"). */
  workspaces?: McpServerWorkspaces
}): React.JSX.Element {
  const t = useTranslate()
  const [step, setStep] = useState<Step | null>(null)
  const [customUnsaved, setCustomUnsaved] = useState(false)
  // Each opening's adds answer only that opening: one from before a close must not close or reset a later one.
  const opening = useRef(0)
  const close = (): void => {
    opening.current += 1
    onOpenChange(false)
    setStep(null)
    setCustomUnsaved(false)
  }
  const backToCatalog = (): void => {
    setStep(null)
    setCustomUnsaved(false)
  }
  /** After an add: on to its sign-in when Orca signs in to it, else done. */
  const added = (server: McpServerView): void => {
    close()
    if (mcpServerNeedsSignIn(server)) {
      onSignIn({ id: server.id, name: server.name, detail: server.detail })
      return
    }
    void showMcpServerChangeToast(
      target,
      t('settings.mcpServers.toast.added', '{{name}} added', { name: mcpServerTitle(server) })
    )
  }
  const addEntry = (entry: McpServerCatalogEntry, url: string): void => {
    setCustomUnsaved(false)
    setStep({ kind: 'adding', entry })
    const asked = opening.current
    void addMcpServer(target, {
      source: url,
      name: catalogInstallName(entry, servers),
      ...(workspaces ? { workspaces } : {})
    }).then(
      (server) => (opening.current === asked ? added(server) : undefined),
      (error: unknown) => {
        toast.error(botToolErrorMessage(error))
        if (opening.current === asked) {
          setStep(null)
        }
      }
    )
  }
  const pickEntry = (entry: McpServerCatalogEntry): void => {
    setCustomUnsaved(false)
    if (entry.headers) {
      setStep(customStart(entry))
    } else if (entry.variable) {
      setStep({ kind: 'variable', entry })
    } else {
      addEntry(entry, entry.url)
    }
  }
  const title = t('settings.mcpServers.add.title', 'Add an MCP server')
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        size="flush"
        showCloseButton={false}
        aria-describedby={undefined}
        onInteractOutside={preventOutsideDismissWhenDirty(() => customUnsaved)}
        data-step={step !== null}
        data-form={step?.kind === 'custom'}
        className="flex h-175 max-h-[calc(100vh-4rem)] flex-col overflow-hidden sm:max-w-[min(57.5rem,calc(100vw-4rem))] data-[step=true]:h-auto data-[step=true]:sm:max-w-115 data-[form=true]:sm:max-w-120"
      >
        {step?.kind === 'custom' ? (
          <McpCustomServerStep
            target={target}
            servers={servers}
            initial={step.initial}
            headerPrefixes={step.headerPrefixes}
            workspaces={workspaces}
            onAdded={(addedServers) => {
              const [only] = addedServers
              if (addedServers.length === 1 && only) {
                added(only)
                return
              }
              close()
              void showMcpServerChangeToast(
                target,
                t('settings.mcpServers.toast.addedMany', '{{count}} servers added', {
                  count: addedServers.length,
                  defaultValue_one: '{{count}} server added'
                })
              )
            }}
            onUnsavedChange={setCustomUnsaved}
            onCancel={backToCatalog}
          />
        ) : step?.kind === 'variable' ? (
          <>
            <DialogTitle className="sr-only">{title}</DialogTitle>
            <BotAppStepHeader onBack={backToCatalog} onClose={close} />
            <BotAppUrlVariableForm
              className="px-6 pt-1 pb-6"
              app={{
                name: step.entry.id,
                title: step.entry.name,
                line: mcpCatalogLine(step.entry, t),
                url: step.entry.url,
                variable: step.entry.variable,
                logo: <BotAppBrandLogo app={step.entry} size="lg" />
              }}
              variable={step.entry.variable!}
              onAdd={(url) => addEntry(step.entry, url)}
              onUnsavedChange={setCustomUnsaved}
            />
          </>
        ) : step?.kind === 'adding' ? (
          <>
            <DialogTitle className="sr-only">{title}</DialogTitle>
            <BotAppStepHeader onClose={close} />
            <BotAppOutcome
              logo={<BotAppBrandLogo app={step.entry} size="lg" />}
              title={t('bots.apps.mcp.adding', 'Adding {{app}}…', { app: step.entry.name })}
              line={null}
              actions={null}
            />
          </>
        ) : open ? (
          <Catalog
            servers={servers}
            onAdd={pickEntry}
            onCustom={() => {
              setCustomUnsaved(false)
              setStep({ kind: 'custom' })
            }}
            onManage={(server) => {
              close()
              onManage(server)
            }}
            onClose={close}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
