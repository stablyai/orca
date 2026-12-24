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
