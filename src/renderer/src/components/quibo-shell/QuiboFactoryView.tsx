import type React from 'react'
import { useState } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { QuiboCostsTab } from './QuiboCostsTab'
import { QuiboEvalsTab } from './QuiboEvalsTab'
import { QuiboHealthTab } from './QuiboHealthTab'
import { QuiboPipelineTab, type QuiboPipelineTabProps } from './QuiboPipelineTab'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboShellState } from './use-quibo-shell-state'

type FactoryTabProps = QuiboPipelineTabProps & {
  /** One organisation on one computer; what a tab remembers belongs to it. */
  scope: string
  pipelineSearch: string
  onFindInPipeline: (search: string) => void
}
type FactoryTab = {
  id: string
  label: (t: Translate) => string
  render: (props: FactoryTabProps) => React.ReactNode
}

const BOARD = 'pipeline'

/** Add a tab here once it has something to show; an entry is all it needs. */
const FACTORY_TABS: readonly FactoryTab[] = [
  {
    id: BOARD,
    label: (t) => t('quibo.shell.factory.tabBoard', 'Board'),
    render: ({ scope, pipelineSearch, ...props }) => (
      <QuiboPipelineTab key={scope} kind="board" initialSearch={pipelineSearch} {...props} />
    )
  },
  {
    id: 'runs',
    label: (t) => t('quibo.shell.factory.tabRuns', 'Runs'),
    render: ({ scope, ...props }) => <QuiboPipelineTab key={scope} kind="runs" {...props} />
  },
  {
    id: 'costs',
    label: (t) => t('quibo.shell.factory.tabCosts', 'Costs'),
    render: ({ scope, state, activeOrg, onFindInPipeline }) => (
      <QuiboCostsTab
        key={scope}
        state={state}
        activeOrg={activeOrg}
        onFindInPipeline={onFindInPipeline}
      />
    )
  },
  {
    id: 'evals',
    label: (t) => t('quibo.shell.factory.tabEvals', 'Self-evals'),
    render: ({ scope, state, activeOrg, onFindInPipeline }) => (
      <QuiboEvalsTab
        key={scope}
        state={state}
        activeOrg={activeOrg}
        onFindInPipeline={onFindInPipeline}
      />
    )
  },
  {
    id: 'health',
    label: (t) => t('quibo.shell.factory.tabHealth', 'Health'),
    render: ({ scope, state, activeOrg, onFindInPipeline }) => (
      <QuiboHealthTab
        key={scope}
        state={state}
        activeOrg={activeOrg}
        onFindInPipeline={onFindInPipeline}
      />
    )
  }
]

export type QuiboFactoryViewProps = Omit<QuiboPipelineTabProps, 'activeOrg' | 'state'> & {
  activeOrg: QuiboOrgSummary | null
  initialTab?: 'pipeline' | 'costs'
  initialSearch?: string
  state: QuiboPipelineTabProps['state'] & Pick<QuiboShellState, 'orgsLoading'>
}

/** The selected organisation's factory, on the selected computer. */
export function QuiboFactoryView({
  activeOrg,
  initialTab = BOARD,
  initialSearch = '',
  ...props
}: QuiboFactoryViewProps): React.JSX.Element {
  const t = useTranslate()
  const [tab, setTab] = useState<string>(initialTab)
  const { activeComputer, orgsLoading } = props.state
  const scope = JSON.stringify([activeComputer.id, activeOrg?.name])
  const [found, setFound] = useState<{ scope: string; search: string } | null>({
    scope,
    search: initialSearch
  })
  return (
    <div
      data-testid="quibo-factory-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="px-5 pt-5">
        <h1 className="text-lg font-semibold">{t('quibo.shell.nav.factory', 'Pipeline')}</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {[activeOrg?.name, formatComputerName(activeComputer.label)].filter(Boolean).join(' · ')}
        </p>
      </header>
      {activeOrg ? (
        <Tabs
          value={tab}
          onValueChange={(next) => {
            setTab(next)
            setFound(null)
            props.drawer.close()
          }}
          className="min-h-0 flex-1"
        >
          <div className="mt-2 h-9 shrink-0 border-b border-border px-5">
            <TabsList variant="line" size="header">
              {FACTORY_TABS.map(({ id, label }) => (
                <TabsTrigger key={id} value={id}>
                  {label(t)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {FACTORY_TABS.map(({ id, render }) => (
            <TabsContent key={id} value={id} className="flex min-h-0 flex-col">
              {render({
                ...props,
                activeOrg,
                scope,
                pipelineSearch: found?.scope === scope ? found.search : '',
                onFindInPipeline: (search) => {
                  setFound({ scope, search })
                  setTab(BOARD)
                }
              })}
            </TabsContent>
          ))}
        </Tabs>
      ) : orgsLoading ? (
        <div className="p-5">
          <DelayedLoadingStatus label={t('quibo.shell.factory.loading', 'Loading tickets…')} />
        </div>
      ) : (
        <p className="p-5 text-xs text-muted-foreground">
          {t(
            'quibo.shell.factory.noOrganisation',
            'No organisation on this computer. Add one in Settings, or select another computer.'
          )}
        </p>
      )}
    </div>
  )
}
