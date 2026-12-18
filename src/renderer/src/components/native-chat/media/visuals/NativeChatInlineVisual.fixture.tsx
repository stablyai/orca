import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'

const SAMPLE_HTML = `<!doctype html>
<html><body style="margin:0;padding:16px;font-family:system-ui,sans-serif">
<h3 style="margin:0 0 12px">Sample weekly signups</h3>
<div style="display:flex;align-items:flex-end;gap:10px;height:120px">
${[40, 65, 52, 88, 74, 96, 60]
  .map(
    (value) =>
      `<div style="flex:1;height:${value}%;border-radius:6px 6px 0 0;background:#6366f1"></div>`
  )
  .join('')}
</div>
</body></html>`

function stubVisualRead(): void {
  const runtime: unknown = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    call: async ({ method }: { method: string }) =>
      method === 'agentSession.readVisual'
        ? {
            ok: true,
            result: {
              ok: true,
              revision: 'fixture-1',
              html: SAMPLE_HTML,
              path: '/tmp/fixture/sample-signups.html'
            }
          }
        : { ok: false, error: { code: 'runtime_error', message: 'not in this fixture' } }
  })
}

export const ready = defineFixture({
  width: 640,
  setup: stubVisualRead,
  render: () => (
    <div className="p-4">
      <NativeChatInlineVisual
        owner={{ target: { kind: 'local' }, sessionId: 'fixture-session', worktreeId: 'wt-1' }}
        file="sample-signups.html"
        title="Sample weekly signups"
      />
    </div>
  )
})

async function clickZoomIn(times: number): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')
    if (button) {
      for (let click = 0; click < times; click += 1) {
        button.click()
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const zoomedIn = defineFixture({
  width: 640,
  setup: stubVisualRead,
  render: ready.render,
  interact: () => clickZoomIn(3)
})

function pointer(type: string, x: number, y: number): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 2,
    buttons: type === 'pointerup' ? 0 : 2,
    clientX: x,
    clientY: y
  })
}

export const zoomedAndDragged = defineFixture({
  width: 640,
  setup: stubVisualRead,
  render: ready.render,
  interact: async (frame) => {
    await clickZoomIn(3)
    await new Promise((resolve) => setTimeout(resolve, 250))
    const overlay = frame.querySelector<HTMLElement>('.cursor-grab')
    if (!overlay) {
      return
    }
    const rect = overlay.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    overlay.dispatchEvent(pointer('pointerdown', x, y))
    overlay.dispatchEvent(pointer('pointermove', x - 240, y - 120))
    overlay.dispatchEvent(pointer('pointerup', x - 240, y - 120))
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})
