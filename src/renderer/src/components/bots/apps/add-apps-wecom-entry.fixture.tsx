import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { AddConnectorDialog } from '../AddConnectorDialog'
import { base, stub } from '../bot-connectors-host-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import { refreshBotWeCom } from '@/lib/bot-wecom-state'

/** The local chat connectors a host has before anything is added: their reads answer, with nothing in them. */
function stubChatConnectors(): void {
  const previous = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.wecom.state') {
        return { ok: true, result: { ok: true, value: { bots: [] } } }
      }
      if (args.method === 'bots.lark.state') {
        return { ok: true, result: { ok: true, value: { apps: [] } } }
      }
      if (args.method === 'bots.telegram.state') {
        return { ok: true, result: { ok: true, value: { bots: [] } } }
      }
      return previous(args)
    }
  })
  void refreshBotWeCom('local')
  void refreshBotLark('local')
  void refreshBotTelegram('local')
}

// Add apps is fixed and portalled, so it opens inside a box this wide instead of the page's viewport.
function Stage({ width, height }: { width: number; height: number }): React.JSX.Element {
  const [box, setBox] = useState<HTMLElement | null>(null)
  return (
    <div ref={setBox} className="relative bg-background" style={{ width, height }}>
      <style>{`[data-slot="dialog-content"]{max-width:${width}px !important}`}</style>
      {box ? (
        <PortalContainerContext.Provider value={box}>
          <AddConnectorDialog bot={base} open onOpenChange={() => {}} onAdd={() => {}} />
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

/** The chat connectors' entries, filtered to the chat chip so the whole list fits one screen. */
export const chatEntries = defineFixture({
  width: 900,
  setup: () => {
    stub({ linearLinked: true, composio: false })
    stubChatConnectors()
  },
  render: () => <Stage width={900} height={560} />,
  interact: async (frame) => {
    for (let tries = 0; tries < 40; tries += 1) {
      const chip = Array.from(frame.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === '聊天'
      )
      if (chip) {
        chip.click()
        return
      }
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }
})
