import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'

// Leave the page unpadded so its edges show against the reply text.
const SAMPLE_HTML = `<!doctype html>
<html><body style="margin:0;background:var(--background);color:var(--foreground)">
<h3 style="margin:0 0 12px;font-size:14px">Sample weekly signups</h3>
<div style="display:flex;align-items:flex-end;gap:10px;height:120px">
${[40, 65, 52, 88, 74, 96, 60]
  .map(
    (value) =>
      `<div style="flex:1;height:${value}%;border-radius:6px 6px 0 0;background:var(--chart-1)"></div>`
  )
  .join('')}
</div>
<table style="width:100%;margin-top:16px;border-collapse:collapse;text-align:left">
${[
  ['Plan', 'Signups', 'Change'],
  ['Free', '312', '+8%'],
  ['Team', '163', '+14%']
]
  .map(
    (row) =>
      `<tr>${row.map((cell) => `<td style="padding:8px 0;border-top:1px solid var(--border)">${cell}</td>`).join('')}</tr>`
  )
  .join('')}
</table>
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
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <p className="text-sm text-chat-foreground">Signups grew again this week.</p>
      <NativeChatInlineVisual
        owner={{ target: { kind: 'local' }, sessionId: 'fixture-session', worktreeId: 'wt-1' }}
        file="sample-signups.html"
        title="Sample weekly signups"
      />
      <p className="text-sm text-chat-foreground">Team plans grew the fastest.</p>
    </div>
  )
})

export const expanded = defineFixture({
  ...ready,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-native-chat-visual-expand]')?.click()
  }
})
