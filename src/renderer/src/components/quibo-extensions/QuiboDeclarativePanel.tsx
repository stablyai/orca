import type { ComponentProps, ComponentType, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { FACTORY_GLANCE_TAB_KEY } from '../factory-page/quibo-factory-view'
import { PluginDeclarativePanel } from '../right-sidebar/plugin-panels/declarative/PluginDeclarativePanel'

type PanelProps = ComponentProps<typeof PluginDeclarativePanel>

type QuiboDeclarativePanelProps = Pick<PanelProps, 'tabKey' | 'surface'> &
  (
    | (PanelProps & { panelKey: string; message?: undefined })
    | { message: ComponentType<{ children: ReactNode }>; children: ReactNode }
  )

/**
 * A declarative panel, or the message shown in its place, under the Factory glance's own button.
 * `panelKey` is not `key`, so the button stays mounted when the panel below it remounts.
 */
export function QuiboDeclarativePanel(props: QuiboDeclarativePanelProps): React.JSX.Element {
  const t = useTranslate()
  let view: React.JSX.Element
  if (props.message) {
    const { message: Message, children } = props
    view = <Message>{children}</Message>
  } else {
    const { panelKey, message: _message, ...panel } = props
    view = <PluginDeclarativePanel key={panelKey} {...panel} />
  }
  if (props.surface !== 'sidebar' || props.tabKey !== FACTORY_GLANCE_TAB_KEY) {
    return view
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border p-2">
        <Button size="sm" className="w-full" onClick={appStoreActions.openFactoryPage}>
          {t('app.factoryPage.open', 'Open Factory')}
        </Button>
      </div>
      {view}
    </div>
  )
}
