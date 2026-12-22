import type React from 'react'
import { useState } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { QuiboPipelineTab, type QuiboPipelineTabProps } from './QuiboPipelineTab'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboShellState } from './use-quibo-shell-state'

type FactoryTab = {
  id: string
  label: (t: Translate) => string
  render: (props: QuiboPipelineTabProps) => React.ReactNode
}

/** Add a tab here once it has something to show; an entry is all it needs. */
const FACTORY_TABS: readonly FactoryTab[] = [
  {
    id: 'pipeline',
    label: (t) => t('quibo.shell.factory.tabPipeline', 'Pipeline'),
    // Keyed: filters belong to one organisation on one computer.
    render: (props) => (
      <QuiboPipelineTab
        key={JSON.stringify([props.state.activeComputer.id, props.activeOrg.name])}
        {...props}
      />
    )
  }
]

export type QuiboFactoryViewProps = Omit<QuiboPipelineTabProps, 'activeOrg' | 'state'> & {
  activeOrg: QuiboOrgSummary | null
  state: QuiboPipelineTabProps['state'] & Pick<QuiboShellState, 'orgsLoading'>
}

/** The selected organisation's factory, on the selected computer. */
export function QuiboFactoryView({
  activeOrg,
  ...props
}: QuiboFactoryViewProps): React.JSX.Element {
  const t = useTranslate()
  const [tab, setTab] = useState(FACTORY_TABS[0].id)
  const { activeComputer, orgsLoading } = props.state
  return (
    <div
      data-testid="quibo-factory-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="px-5 pt-5">
        <h1 className="text-lg font-semibold">{t('quibo.shell.nav.factory', 'Factory')}</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {[activeOrg?.name, formatComputerName(activeComputer.label)].filter(Boolean).join(' · ')}
        </p>
      </header>
      {activeOrg ? (
        <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1">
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
              {render({ ...props, activeOrg })}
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
