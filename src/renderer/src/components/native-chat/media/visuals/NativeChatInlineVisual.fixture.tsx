import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'

// No side padding on the page, as the orca-chat-visuals skill asks, so the card's own inset shows.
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

const SAMPLE_LATENCY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540" font-family="ui-sans-serif,system-ui,-apple-system,sans-serif">
  <rect width="960" height="540" rx="16" fill="#0f172a"/>
  <rect x="24" y="24" width="912" height="492" rx="12" fill="#111827" stroke="#334155"/>
  <text x="52" y="72" fill="#f8fafc" font-size="24" font-weight="600">API Gateway Latency Snapshot</text>
  <text x="52" y="100" fill="#94a3b8" font-size="14">Synthetic fixture data · 24h rolling window · us-east / eu-west / ap-south</text>
  <g transform="translate(52 128)">
    <rect width="264" height="104" rx="10" fill="#1e293b" stroke="#334155"/>
    <text x="20" y="34" fill="#94a3b8" font-size="13">p50 Median</text>
    <text x="20" y="76" fill="#38bdf8" font-size="34" font-weight="700">18.4 ms</text>
    <rect x="292" width="264" height="104" rx="10" fill="#1e293b" stroke="#334155"/>
    <text x="312" y="34" fill="#94a3b8" font-size="13">p95 Tail</text>
    <text x="312" y="76" fill="#a78bfa" font-size="34" font-weight="700">46.2 ms</text>
    <rect x="584" width="272" height="104" rx="10" fill="#1e293b" stroke="#334155"/>
    <text x="604" y="34" fill="#94a3b8" font-size="13">p99 Peak</text>
    <text x="604" y="76" fill="#34d399" font-size="34" font-weight="700">89.7 ms</text>
  </g>
  <g transform="translate(52 260)">
    <rect width="856" height="224" rx="10" fill="#0b1220" stroke="#1e293b"/>
    <line x1="48" y1="48" x2="824" y2="48" stroke="#1e293b" stroke-dasharray="4 4"/>
    <line x1="48" y1="108" x2="824" y2="108" stroke="#1e293b" stroke-dasharray="4 4"/>
    <line x1="48" y1="168" x2="824" y2="168" stroke="#1e293b" stroke-dasharray="4 4"/>
    <polyline fill="none" stroke="#38bdf8" stroke-width="3" points="48,162 158,154 268,158 378,144 488,148 598,136 708,142 824,132"/>
    <polyline fill="none" stroke="#a78bfa" stroke-width="3" points="48,128 158,122 268,112 378,118 488,96 598,104 708,92 824,98"/>
    <polyline fill="none" stroke="#34d399" stroke-width="3" points="48,88 158,76 268,84 378,64 488,72 598,58 708,68 824,52"/>
    <text x="48" y="204" fill="#64748b" font-size="12">00:00</text>
    <text x="268" y="204" fill="#64748b" font-size="12">08:00</text>
    <text x="488" y="204" fill="#64748b" font-size="12">16:00</text>
    <text x="786" y="204" fill="#64748b" font-size="12">24:00</text>
  </g>
</svg>`

const SAMPLE_IMAGE_HTML = `<!doctype html>
<html><body style="margin:0;background:var(--background);color:var(--foreground)">
<h3 style="margin:0 0 8px;font-size:14px">Latency report screenshot</h3>
<p style="margin:0 0 12px;font-size:13px;color:var(--muted-foreground)">Click the screenshot below to inspect it in the zoom viewer.</p>
<img src="latency-snapshot.svg" alt="API Gateway Latency Snapshot" style="display:block;width:100%;height:auto;border-radius:8px;border:1px solid var(--border)">
</body></html>`

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function stubVisualRead(options?: { html?: string; revision?: string; path?: string }): void {
  const runtime: unknown = window.api.runtime
  const html = options?.html ?? SAMPLE_HTML
  const revision = options?.revision ?? 'fixture-1'
  const path = options?.path ?? '/tmp/fixture/sample-signups.html'
  const svgBase64 = toBase64(SAMPLE_LATENCY_SVG)
  const svgSizeBytes = new TextEncoder().encode(SAMPLE_LATENCY_SVG).byteLength
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    call: async ({ method }: { method: string }) => {
      if (method === 'agentSession.readVisual') {
        return { ok: true, result: { ok: true, revision, html, path } }
      }
      if (method === 'agentSession.readVisualImage') {
        return {
          ok: true,
          result: {
            ok: true,
            revision: 'fixture-img-1',
            mimeType: 'image/svg+xml',
            sizeBytes: svgSizeBytes,
            offset: 0,
            base64: svgBase64
          }
        }
      }
      return { ok: false, error: { code: 'runtime_error', message: 'not in this fixture' } }
    }
  })
}

export const ready = defineFixture({
  width: 640,
  setup: () => stubVisualRead(),
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatInlineVisual
        owner={{ target: { kind: 'local' }, sessionId: 'fixture-session', worktreeId: 'wt-1' }}
        file="sample-signups.html"
        title="Sample weekly signups"
      />
    </div>
  )
})

export const withImage = defineFixture({
  width: 640,
  setup: () =>
    stubVisualRead({
      html: SAMPLE_IMAGE_HTML,
      revision: 'fixture-image-1',
      path: '/tmp/fixture/latency-report.html'
    }),
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatInlineVisual
        owner={{ target: { kind: 'local' }, sessionId: 'fixture-session-img', worktreeId: 'wt-1' }}
        file="latency-report.html"
        title="Latency report"
      />
    </div>
  )
})
