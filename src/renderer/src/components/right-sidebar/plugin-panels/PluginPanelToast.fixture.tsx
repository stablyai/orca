import { defineFixture } from '../../../component-fixtures/component-fixture'
import { usePluginPanelToastStore } from '@/store/plugins/panel-toast/panel-toast-store'
import { PluginPanelToast } from './PluginPanelToast'

const TAB_KEY = 'plugin:samples.layout/panel'

export const success = defineFixture({
  width: 320,
  setup() {
    usePluginPanelToastStore.getState().show(
      TAB_KEY,
      {
        title: 'Layout saved',
        body: '3 cards moved to Trash',
        tone: 'success'
      },
      'fixture'
    )
  },
  render: () => (
    <div className="relative h-24 rounded-md border border-border bg-background">
      <p className="p-3 text-xs text-muted-foreground">Panel content</p>
      <PluginPanelToast tabKey={TAB_KEY} instanceId="fixture" />
    </div>
  )
})
