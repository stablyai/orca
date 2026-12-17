import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { LazyAddConnectorDialog } from '../lazy-bot-dialogs'
import { base, stub } from '../bot-connectors-host-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import { refreshBotWeCom } from '@/lib/bot-wecom-state'

/** The local chat connectors a host has before anything is added: their reads answer, with nothing in them. */
function stubChatConnectors(enabled = true): void {
  const previous = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.wecom.state') {
        if (!enabled) {
          return { ok: true, result: { ok: false, error: 'wecom_off' } }
        }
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
      <style>{`[data-slot="dialog-content"]{max-width:900px !important}`}</style>
      {box ? (
        <PortalContainerContext.Provider value={box}>
          <LazyAddConnectorDialog bot={base} open onOpenChange={() => {}} onAdd={() => {}} />
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

/** The chat connectors' entries, filtered to the chat chip so the whole list fits one screen. */
function entries(enabled: boolean) {
  return defineFixture({
    width: 1280,
    setup: () => {
      stub({ linearLinked: true, composio: false })
      stubChatConnectors(enabled)
    },
    render: () => <Stage width={1280} height={800} />,
    interact: async (frame) => {
      for (let tries = 0; tries < 40; tries += 1) {
        const chip = Array.from(frame.querySelectorAll('button')).find((button) =>
          ['Chat', '聊天'].includes(button.textContent?.trim() ?? '')
        )
        if (chip) {
          chip.click()
          return
        }
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
    }
  })
}
export const chatEntries = entries(true)
export const before = entries(false)
